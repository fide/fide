import { EnvironmentId } from "@t3tools/contracts";
import { useAction, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { ChevronRightIcon, EllipsisIcon, PauseIcon, PlayIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { connectionRoutes, connectionStatusText } from "@t3tools/client-runtime/connection";
import { FideSandboxCard, FideSandboxNameForm, FideSandboxPauseAfterRow } from "./FideSandboxCard";
import { FideSandboxServices, type ServiceTone } from "./FideSandboxServices";
import { useAtomCommand } from "~/state/use-atom-command";
import { workspaceConnections } from "./cloudConnectionState";
import { useWorkspaceConnections } from "./FideWorkspaceConnectionSync";
import { EnvironmentRoutesList } from "~/components/settings/EnvironmentRoutesList";
import { SessionPermissions } from "~/components/settings/SessionPermissions";
import { type EnvironmentPresentation, useEnvironment } from "~/state/environments";
import { cn } from "~/lib/utils";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import {
  type CloudEnvironment,
  type CloudProvider,
  type CloudServerStatus,
  cloudApi,
  cloudErrorMessage,
} from "./convexApi";
import {
  useFideCloudConnect,
  useFideCloudConnectedEnvironmentId,
} from "./FideCloudConnectionScope";
import { ACCESS_MODE_LABELS } from "./FideAccessModeChoice";
import { FideSharingAccessMenuItem } from "./FideConnectControls";

const CLOUD_STATUS_LABELS: Record<CloudEnvironment["status"], string> = {
  creating: "Creating…",
  running: "Running",
  pausing: "Pausing…",
  paused: "Paused",
  resuming: "Resuming…",
  checking: "Checking status…",
  deleting: "Deleting…",
  deleted: "Deleted",
  uncertain: "Status uncertain",
};

const MINUTE_MS = 60_000;

/** Time left before the sandbox pauses: whole minutes, then seconds in the last minute. */
function FidePauseCountdown({ expiresAt }: { readonly expiresAt: number }) {
  const [now, setNow] = useState(Date.now);
  const remaining = expiresAt - now;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock: wakes only when the displayed value can change, each second in the last minute and otherwise at the next minute boundary
  useEffect(() => {
    if (remaining <= 0) return;
    const delay = remaining <= MINUTE_MS ? 1000 : (remaining % MINUTE_MS || MINUTE_MS) + 50;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [remaining]);
  if (remaining <= 0) return null;
  return (
    <Badge size="sm" variant={remaining <= 5 * MINUTE_MS ? "warning" : "outline"}>
      {remaining <= MINUTE_MS
        ? `${Math.ceil(remaining / 1000)}s left`
        : `${Math.ceil(remaining / MINUTE_MS)} min left`}
    </Badge>
  );
}

const SERVER_UNREACHABLE = "Could not reach the sandbox's Fide server.";

type ServerCheck =
  | { readonly kind: "unreachable"; readonly message: string }
  | {
      readonly kind: "answered";
      readonly status: CloudServerStatus;
      readonly providers: readonly CloudProvider[];
    };

/** Asks the sandbox's Fide server for T3 Code's state once it is running, and again on `refresh`. */
function useServerCheck(publicId: string, enabled: boolean) {
  const request = useAction(cloudApi.environmentServer.request);
  const [check, setCheck] = useState<ServerCheck | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const latest = useRef(0);

  async function load() {
    const id = ++latest.current;
    let next: ServerCheck;
    try {
      const answer = await request({ publicId, operation: "status" });
      if (answer.operation !== "status") {
        next = { kind: "unreachable", message: SERVER_UNREACHABLE };
      } else {
        const listed =
          answer.status.state === "available"
            ? await request({ publicId, operation: "providers.list" })
            : null;
        next = {
          kind: "answered",
          status: answer.status,
          providers: listed?.operation === "providers.list" ? listed.providers : [],
        };
      }
    } catch (cause) {
      next = { kind: "unreachable", message: cloudErrorMessage(cause, SERVER_UNREACHABLE) };
    }
    // A newer check owns the display.
    if (id === latest.current) setCheck(next);
  }

  async function refresh() {
    setRechecking(true);
    await load().finally(() => setRechecking(false));
  }

  const loadOnce = useEffectEvent(() => void load());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts one server check when the sandbox becomes running and abandons it when the sandbox stops
  useEffect(() => {
    if (!enabled) return;
    loadOnce();
    return () => {
      latest.current += 1;
    };
  }, [enabled]);

  return {
    check: enabled ? check : null,
    checking: enabled && (check === null || rechecking),
    refresh,
  };
}

function serverStatus(
  check: ServerCheck | null,
  checking: boolean,
): {
  readonly label: string;
  readonly tone: ServiceTone;
  readonly providers: readonly CloudProvider[];
} {
  if (check === null || (checking && check.kind === "unreachable"))
    return { label: "Checking…", tone: "pending", providers: [] };
  if (check.kind === "unreachable")
    return { label: "Not answering", tone: "problem", providers: [] };
  if (check.status.state !== "available") {
    return check.status.transportConnected
      ? { label: "Not authenticated", tone: "problem", providers: [] }
      : { label: "Starting", tone: "pending", providers: [] };
  }
  return { label: "Ready", tone: "ready", providers: check.providers };
}

/** Same look as the Routes and Permissions toggles on T3 Code's environment rows. */
function Disclosure({
  open,
  controls,
  onToggle,
  children,
}: {
  readonly open: boolean;
  readonly controls?: string;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="inline-flex shrink-0 items-center gap-0.5 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {children}
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
          open && "rotate-90",
        )}
      />
    </button>
  );
}

/** Runs one backend request for a row, keeping its busy state and the error to show. */
function useRowRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(request: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    let succeeded: boolean;
    try {
      await request();
      succeeded = true;
    } catch (cause) {
      setError(cloudErrorMessage(cause, fallback));
      succeeded = false;
    }
    setBusy(false);
    return succeeded;
  }

  return { busy, setBusy, error, setError, run };
}

function confirmForget(environment: CloudEnvironment) {
  const consoleHint =
    environment.hostKind === "sprites"
      ? "Delete it in the Fly.io Sprites console."
      : environment.hostKind === "boat"
        ? "Delete it in the Boat dashboard."
        : "Delete it in the E2B console.";
  return requestConfirmDialog(
    `Forget ${environment.name} in Fide?\nAny remaining sandbox can still incur charges. ${consoleHint}`,
    { variant: "destructive" },
  );
}

function confirmDelete(environment: CloudEnvironment) {
  return requestConfirmDialog(`Delete ${environment.name}?\nDeleting a sandbox cannot be undone.`, {
    variant: "destructive",
  });
}

/**
 * One cloud sandbox. Members connect to, pause, and resume the ones they can reach (their own and
 * Shared ones); only workspace owners rename, delete, forget, or start the server, and see other
 * members' Personal sandboxes as lifecycle-only rows. The backend enforces all of this.
 */
export function FideSandboxRow(props: {
  readonly environment: CloudEnvironment;
  readonly workspacePublicId: string;
  readonly canManage: boolean;
  readonly autoConnect: boolean;
  readonly onAddRoute: ((environment: EnvironmentPresentation) => void) | undefined;
}) {
  return props.environment.adminLifecycleOnly ? (
    <LifecycleOnlySandboxRow environment={props.environment} />
  ) : (
    <ReachableSandboxRow {...props} />
  );
}

/**
 * A member's Personal sandbox shown to a workspace owner for cost and cleanup: pause, delete, or
 * forget it, but never connect, resume, or change who can use it.
 */
function LifecycleOnlySandboxRow({ environment }: { readonly environment: CloudEnvironment }) {
  const lifecycle = useMutation(cloudApi.environments.lifecycle);
  const forget = useMutation(cloudApi.environments.forget);
  const remove = useMutation(cloudApi.environments.remove);
  const { busy, error, setError, run } = useRowRequest();
  const { publicId, status } = environment;
  const [previousStatus, setPreviousStatus] = useState(status);
  if (previousStatus !== status) {
    setPreviousStatus(status);
    setError(null);
  }
  const running = status === "running";
  const settled = running || status === "paused" || status === "uncertain";
  const problems = [
    ...new Set([environment.error, error].filter((message): message is string => Boolean(message))),
  ];

  async function forgetSandbox() {
    if ((await confirmForget(environment)) === true) {
      await run(() => forget({ publicId }), "Could not forget the sandbox.");
    }
  }

  async function deleteSandbox() {
    if ((await confirmDelete(environment)) === true)
      await run(() => remove({ publicId }), "Could not request deletion.");
  }

  return (
    <FideSandboxCard
      title={<h3 className="truncate text-sm font-medium text-foreground">{environment.name}</h3>}
      badges={
        <>
          <Badge size="sm" variant={running ? "success" : "outline"}>
            {CLOUD_STATUS_LABELS[status]}
          </Badge>
          <Badge size="sm" variant="outline">
            {environment.ownerName
              ? `${ACCESS_MODE_LABELS.personal} · ${environment.ownerName}`
              : ACCESS_MODE_LABELS.personal}
          </Badge>
          <Badge size="sm" variant="outline">
            {environment.hostingAccountName ?? "Fide-hosted"}
          </Badge>
        </>
      }
      subtitle="A member's Personal sandbox. You can pause or delete it, but not connect to it."
      actions={
        <>
          {running ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(
                  () => lifecycle({ publicId, operation: "pause" }),
                  "Sandbox operation failed.",
                )
              }
            >
              <PauseIcon />
              Pause
            </Button>
          ) : status === "uncertain" && environment.sandboxRecorded ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(
                  () => lifecycle({ publicId, operation: "refresh" }),
                  "Could not refresh sandbox status.",
                )
              }
            >
              Refresh status
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={`More actions for ${environment.name}`}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {environment.canForget && environment.hostingAccountName ? (
                <MenuItem
                  variant="destructive"
                  disabled={busy || !settled || Boolean(environment.serverStartedAt)}
                  onClick={() => void forgetSandbox()}
                >
                  Forget in Fide
                </MenuItem>
              ) : null}
              <MenuItem
                variant="destructive"
                disabled={busy || !settled || !environment.sandboxRecorded}
                onClick={() => void deleteSandbox()}
              >
                Delete
              </MenuItem>
            </MenuPopup>
          </Menu>
        </>
      }
    >
      {problems.length > 0 ? (
        <div role="alert" className="space-y-1 text-xs text-destructive">
          {problems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </div>
      ) : null}
      {status === "paused" ? (
        <p className="text-xs text-muted-foreground">Only its owner can resume it.</p>
      ) : null}
    </FideSandboxCard>
  );
}

function ReachableSandboxRow({
  environment,
  workspacePublicId,
  canManage,
  autoConnect,
  onAddRoute,
}: {
  readonly environment: CloudEnvironment;
  readonly workspacePublicId: string;
  readonly canManage: boolean;
  readonly autoConnect: boolean;
  readonly onAddRoute: ((environment: EnvironmentPresentation) => void) | undefined;
}) {
  const lifecycle = useMutation(cloudApi.environments.lifecycle);
  const forget = useMutation(cloudApi.environments.forget);
  const remove = useMutation(cloudApi.environments.remove);
  const rename = useMutation(cloudApi.environments.rename);
  const setAutoPause = useMutation(cloudApi.environments.setAutoPause);
  const startServer = useMutation(cloudApi.environmentServer.start);
  const connect = useFideCloudConnect();
  const disconnect = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled, { reportFailure: false });
  const saved = useWorkspaceConnections();
  const hidden = saved?.hidden.has(`sandbox:${environment.publicId}`) ?? false;
  const isSaved = saved?.saved.some(
    (row) => row.kind === "sandbox" && row.id === environment.publicId,
  );
  const { busy, setBusy, error, setError, run } = useRowRequest();
  const [serverRequested, setServerRequested] = useState(false);
  const [editing, setEditing] = useState<"name" | "pause" | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [routesOpen, setRoutesOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const { publicId, status, t3Url } = environment;
  const [previousStatus, setPreviousStatus] = useState(status);
  if (previousStatus !== status) {
    setPreviousStatus(status);
    setError(null);
    setServerRequested(false);
  }
  const running = status === "running";
  // `serverStartedAt` is set while the backend provisions keys and launches `fide serve`, and
  // cleared once the server answers (or fails). Wait for it and the key before probing or auto-connecting.
  const serverStarting = running && environment.serverStartedAt !== undefined;
  const serverUnconfigured = running && !serverStarting && environment.serverConfigured === false;
  const serverReadyToQuery = running && !serverStarting && !serverUnconfigured;
  // Only a settled sandbox accepts a lifecycle request, a pause-time change, or a deletion.
  const settled = running || status === "paused" || status === "uncertain";
  const connectedEnvironmentId = useFideCloudConnectedEnvironmentId(publicId);
  const connected = connectedEnvironmentId !== undefined;
  const server = useServerCheck(publicId, serverReadyToQuery);
  const unreachable = serverReadyToQuery && server.check?.kind === "unreachable";

  async function connectSandbox() {
    if (!t3Url) return;
    setBusy(true);
    setError(null);
    try {
      const environmentId = await connect(publicId, workspacePublicId);
      if (environmentId !== undefined) {
        toastManager.add({
          type: "success",
          title: "Sandbox connected",
          description: `${environment.name} will reconnect in every browser signed in to this workspace.`,
        });
      }
    } catch (cause) {
      setError(
        cause instanceof ConvexError || !(cause instanceof Error)
          ? cloudErrorMessage(cause, SERVER_UNREACHABLE)
          : cause.message,
      );
    }
    setBusy(false);
  }

  // One attempt per row: a failure shows its error and leaves Connect for the person to retry.
  const autoConnected = useRef(false);
  const connectOnce = useEffectEvent(() => void connectSandbox());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts one pairing request when the only sandbox becomes connectable
  useEffect(() => {
    if (
      !autoConnect ||
      hidden ||
      !serverReadyToQuery ||
      !t3Url ||
      connected ||
      autoConnected.current
    )
      return;
    autoConnected.current = true;
    connectOnce();
  }, [autoConnect, hidden, serverReadyToQuery, t3Url, connected]);

  async function disconnectSandbox() {
    if (connectedEnvironmentId === undefined) return;
    setError(null);
    const result = await disconnect(connectedEnvironmentId);
    if (result._tag === "Failure") setError("Could not disconnect the sandbox. Try again.");
  }

  async function hideSandbox() {
    setError(null);
    if (connectedEnvironmentId === undefined) {
      workspaceConnections.hide("sandbox", publicId);
      return;
    }
    const result = await setEnabled({ environmentId: connectedEnvironmentId, enabled: false });
    if (result._tag === "Failure")
      setError("Could not hide the sandbox on this device. Try again.");
  }

  async function forgetSandbox() {
    if ((await confirmForget(environment)) === true) {
      await run(() => forget({ publicId }), "Could not forget the sandbox.");
    }
  }

  async function deleteSandbox() {
    if ((await confirmDelete(environment)) === true)
      await run(() => remove({ publicId }), "Could not request deletion.");
  }

  async function startSandboxServer() {
    const started = await run(() => startServer({ publicId }), "Could not start the Fide server.");
    if (started) setServerRequested(true);
  }

  const presentation = useEnvironment(connectedEnvironmentId ?? EnvironmentId.make(publicId));
  // A healthy link is the Running badge's business; anything else belongs with T3 Code.
  const connection =
    connected && presentation && presentation.connection.phase !== "connected"
      ? connectionStatusText(presentation.connection)
      : null;
  const routeCount = presentation ? connectionRoutes(presentation.entry).length : 0;
  const t3 = serverStarting
    ? { label: "Starting…", tone: "pending" as const, providers: [] }
    : serverUnconfigured
      ? { label: "Not set up", tone: "problem" as const, providers: [] }
      : running
        ? serverStatus(server.check, server.checking)
        : null;
  const problems = [
    ...new Set(
      [
        environment.error,
        error,
        unreachable && server.check?.kind === "unreachable" ? server.check.message : null,
      ].filter((message): message is string => Boolean(message)),
    ),
  ];

  const lifecycleAction =
    running || status === "paused" ? (
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() =>
          void run(
            () => lifecycle({ publicId, operation: running ? "pause" : "resume" }),
            "Sandbox operation failed.",
          )
        }
      >
        {running ? <PauseIcon /> : <PlayIcon />}
        {running ? "Pause" : "Resume"}
      </Button>
    ) : status === "uncertain" && environment.sandboxRecorded ? (
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() =>
          void run(
            () => lifecycle({ publicId, operation: "refresh" }),
            "Could not refresh sandbox status.",
          )
        }
      >
        Refresh status
      </Button>
    ) : null;

  return (
    <FideSandboxCard
      editingHeader={
        editing === "name" ? (
          <FideSandboxNameForm
            defaultValue={environment.name}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSubmit={(name) => {
              void run(
                () => rename({ publicId, name }),
                "Could not rename the sandbox. Check your connection.",
              ).then((saved) => saved && setEditing(null));
            }}
          />
        ) : null
      }
      title={<h3 className="truncate text-sm font-medium text-foreground">{environment.name}</h3>}
      badges={
        <>
          <Badge size="sm" variant={running ? "success" : "outline"}>
            {CLOUD_STATUS_LABELS[status]}
          </Badge>
          <Badge size="sm" variant="outline">
            {ACCESS_MODE_LABELS[environment.accessMode]}
          </Badge>
          <Badge size="sm" variant="outline">
            {environment.hostingAccountName ?? "Fide-hosted"}
          </Badge>
          {running && environment.expiresAt ? (
            <FidePauseCountdown expiresAt={environment.expiresAt} />
          ) : null}
        </>
      }
      subtitle={
        serverStarting
          ? "Starting Fide server…"
          : running
            ? hidden
              ? "Hidden on this device"
              : (connection ?? (connected ? "Connected to Fide" : "Not connected to Fide"))
            : null
      }
      actions={
        <>
          {serverReadyToQuery && t3Url && !connected && !hidden ? (
            <Button size="sm" disabled={busy} onClick={() => void connectSandbox()}>
              Connect
            </Button>
          ) : null}
          {lifecycleAction}
          {connected || canManage || hidden || isSaved ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label={`More actions for ${environment.name}`}
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                {connected && connectedEnvironmentId !== undefined ? (
                  <FideSharingAccessMenuItem environmentId={connectedEnvironmentId} />
                ) : null}
                {connected ? (
                  <MenuItem onClick={() => void disconnectSandbox()}>
                    Disconnect on all your devices
                  </MenuItem>
                ) : null}
                {hidden ? (
                  <MenuItem onClick={() => workspaceConnections.show("sandbox", publicId)}>
                    Show on this device
                  </MenuItem>
                ) : connected || isSaved ? (
                  <MenuItem onClick={() => void hideSandbox()}>Hide on this device</MenuItem>
                ) : null}
                {canManage ? (
                  <>
                    <MenuItem onClick={() => setEditing("name")}>Rename</MenuItem>
                    {environment.canForget && environment.hostingAccountName ? (
                      <MenuItem
                        variant="destructive"
                        disabled={busy || !settled || Boolean(environment.serverStartedAt)}
                        onClick={() => void forgetSandbox()}
                      >
                        Forget in Fide
                      </MenuItem>
                    ) : null}
                    <MenuItem
                      variant="destructive"
                      disabled={busy || !settled || !environment.sandboxRecorded}
                      onClick={() => void deleteSandbox()}
                    >
                      Delete
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
        </>
      }
    >
      {problems.length > 0 ? (
        <div role="alert" className="space-y-1 text-xs text-destructive">
          {problems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </div>
      ) : null}
      {t3 ? (
        <FideSandboxServices
          status={t3.label}
          tone={t3.tone}
          providers={t3.providers}
          showUnavailable={detailsOpen}
          actions={
            // Starting is a no-op while a server answers, so it is offered only when none does.
            unreachable || serverUnconfigured ? (
              <>
                {canManage ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void startSandboxServer()}
                  >
                    Start server
                  </Button>
                ) : null}
                {unreachable ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={server.checking}
                    onClick={() => void server.refresh()}
                  >
                    {server.checking ? "Checking…" : "Check again"}
                  </Button>
                ) : null}
              </>
            ) : null
          }
        />
      ) : null}
      {!canManage && (unreachable || serverUnconfigured) ? (
        <p className="text-xs text-muted-foreground">
          A workspace owner can start this sandbox's Fide server.
        </p>
      ) : null}
      {running && serverRequested && (unreachable || server.check === null) ? (
        <p className="text-xs text-muted-foreground">
          Starting the Fide server can take up to a minute and a half. Then check again.
        </p>
      ) : null}
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <Disclosure open={detailsOpen} onToggle={() => setDetailsOpen((open) => !open)}>
          Details
        </Disclosure>
        {/* Routes and permissions belong to the connection, so they exist only while connected. */}
        {presentation && onAddRoute ? (
          <>
            <span aria-hidden>·</span>
            <Disclosure open={routesOpen} onToggle={() => setRoutesOpen((open) => !open)}>
              {routeCount === 1 ? "Routes" : `${routeCount} routes`}
            </Disclosure>
          </>
        ) : null}
        {presentation ? (
          <>
            <span aria-hidden>·</span>
            <Disclosure
              open={permissionsOpen}
              controls={`sandbox-permissions-${publicId}`}
              onToggle={() => setPermissionsOpen((open) => !open)}
            >
              Permissions
            </Disclosure>
          </>
        ) : null}
      </div>
      {detailsOpen ? (
        <div>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-2 text-xs">
            <FideSandboxPauseAfterRow
              minutes={environment.autoPauseMinutes}
              mode={environment.autoPauseMode ?? "idle"}
              editing={editing === "pause"}
              busy={busy}
              canEdit={settled && canManage}
              editHint="Mode changes apply immediately; duration changes apply on the next extension, start, or resume."
              onEdit={() => setEditing("pause")}
              onCancel={() => setEditing(null)}
              onSubmit={(minutes, mode) => {
                void run(
                  () => setAutoPause({ publicId, minutes, mode }),
                  "Could not save the pause settings. Check your connection.",
                ).then((saved) => saved && setEditing(null));
              }}
            />
            {running && environment.serverStartedAt ? (
              <>
                <dt className="text-muted-foreground">Started</dt>
                <dd>{new Date(environment.serverStartedAt).toLocaleString()}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Sandbox ID</dt>
            <dd className="truncate font-mono">{publicId}</dd>
            {environment.hostKind === "boat" ? (
              <>
                <dt className="text-muted-foreground">Storage retention</dt>
                <dd className="text-muted-foreground">
                  Boat deletes archived sandbox data after 14 days of inactivity.
                </dd>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}
      {presentation && onAddRoute && routesOpen ? (
        <EnvironmentRoutesList
          environment={presentation}
          onAddRoute={() => onAddRoute(presentation)}
        />
      ) : null}
      {presentation && permissionsOpen ? (
        <div id={`sandbox-permissions-${publicId}`} className="mt-2 border-t border-border/50">
          <SessionPermissions
            environmentId={presentation.environmentId}
            connected={presentation.connection.phase === "connected"}
            routeContext
          />
        </div>
      ) : null}
    </FideSandboxCard>
  );
}
