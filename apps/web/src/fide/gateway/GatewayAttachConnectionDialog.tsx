import type { EnvironmentId, McpServerConfig } from "@t3tools/contracts";
import { useFideSession } from "@fide-work/auth/react";
import { useConvexAuth } from "convex/react";
import { Link2Icon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { useRetainedRelayEnvironments } from "~/state/environments";
import { useFideCloudSandbox } from "../FideCloudConnectionScope";
import { fideCloudAuth } from "../FideCloudProvider";
import { useFideActiveWorkspace } from "../useFideActiveWorkspace";
import {
  buildWorkspaceConnectionMcpConfig,
  connectTargetName,
  connectTargetUrl,
  deriveWorkspaceConnectionServerName,
  evaluateAttachEligibility,
  FULL_ACCESS_NAME,
  fullAccessTarget,
  partitionConnectionsForEnvironment,
  type WorkspaceConnectTarget,
} from "./gatewayAttach.logic";
import { formatToolModeLabel, summarizeConnectionApps } from "./gatewayConnections.logic";
import {
  gatewayConnectedClientsAtom,
  gatewayConnectionsAtom,
  useGatewayQuery,
} from "./gatewayQueries";
import type { GatewayResourceApp } from "./gatewaySchemas";

function isDesktopAppRuntime(): boolean {
  return isElectron || (typeof window !== "undefined" && window.location.protocol === "fide:");
}

function useIsSharedEnvironment(environmentId: EnvironmentId): boolean {
  const sandbox = useFideCloudSandbox(environmentId);
  const retained = useRetainedRelayEnvironments();
  return (
    sandbox?.accessMode === "shared" ||
    retained.get(environmentId)?.environment.accessMode === "shared"
  );
}

function attachServerFor(
  target: WorkspaceConnectTarget,
  takenNames: ReadonlySet<string>,
): { name: string; config: McpServerConfig } {
  const name = deriveWorkspaceConnectionServerName(
    target.kind === "full" ? { id: "full-access", name: FULL_ACCESS_NAME } : target.connection,
    takenNames,
  );
  return { name, config: buildWorkspaceConnectionMcpConfig(connectTargetUrl(target)) };
}

/** Checks eligibility again with the latest data, then attaches; a refusal is shown, not thrown. */
async function attachChecked(
  target: WorkspaceConnectTarget,
  resourceApps: readonly GatewayResourceApp[],
  isShared: boolean,
  takenNames: ReadonlySet<string>,
  onAttach: (server: { name: string; config: McpServerConfig }) => Promise<void>,
): Promise<boolean> {
  const byId = new Map(resourceApps.map((entry) => [entry.app.id, entry] as const));
  const verdict = evaluateAttachEligibility(target, byId, isShared);
  if (!verdict.eligible) {
    toastManager.add({
      type: "error",
      title: `Can't attach ${connectTargetName(target)}`,
      description: verdict.reason,
    });
    return false;
  }
  await onAttach(attachServerFor(target, takenNames));
  return true;
}

function GatewayAttachConnectionBody({
  workspacePublicId,
  environmentId,
  environmentLabel,
  existingUrls,
  takenNames,
  onAttach,
  onClose,
  onOpenConnectionsTab,
}: {
  readonly workspacePublicId: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly existingUrls: ReadonlySet<string>;
  readonly takenNames: ReadonlySet<string>;
  readonly onAttach: (server: { name: string; config: McpServerConfig }) => Promise<void>;
  readonly onClose: () => void;
  readonly onOpenConnectionsTab: () => void;
}) {
  const isShared = useIsSharedEnvironment(environmentId);
  const query = useGatewayQuery(workspacePublicId, gatewayConnectionsAtom(workspacePublicId));
  const clients = useGatewayQuery(
    workspacePublicId,
    gatewayConnectedClientsAtom(workspacePublicId),
  );
  const [attachingKey, setAttachingKey] = useState<string | null>(null);

  const handleSelect = async (key: string, target: WorkspaceConnectTarget) => {
    if (attachingKey !== null || query.data === null) return;
    setAttachingKey(key);
    const attached = await attachChecked(
      target,
      query.data.resources.apps,
      isShared,
      takenNames,
      onAttach,
    ).finally(() => setAttachingKey(null));
    if (attached) onClose();
  };

  const sharedBanner = isShared ? (
    <div className="mb-3 flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
      <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        <strong>{environmentLabel}</strong> is a Shared environment. Only connections whose apps are
        shared with <strong>Everyone</strong> and use shared or credential-free accounts are offered
        here; Full access is not.
      </span>
    </div>
  ) : null;

  if (query.loading) {
    return (
      <>
        {sharedBanner}
        <p className="py-4 text-sm text-muted-foreground">Loading workspace connections…</p>
      </>
    );
  }

  if (query.error !== null) {
    return (
      <>
        {sharedBanner}
        <div className="space-y-2 py-2">
          <p role="alert" className="text-sm text-destructive">
            {query.error.kind === "unauthenticated"
              ? "Your Fide session expired. Sign in again to load workspace connections."
              : query.error.message}
          </p>
          <Button size="sm" variant="outline" onClick={query.refresh}>
            <RefreshCwIcon className="size-3.5" aria-hidden />
            Retry
          </Button>
        </div>
      </>
    );
  }

  if (query.data === null) return null;
  const { connections } = query.data;
  const resourceApps = query.data.resources.apps;
  const { eligible, excluded } = partitionConnectionsForEnvironment(
    connections,
    resourceApps,
    isShared,
  );
  const resourceAppsById = new Map(resourceApps.map((entry) => [entry.app.id, entry]));
  const fullAccess = clients.data === null ? null : fullAccessTarget(clients.data.gatewayOrigin);

  const option = (
    key: string,
    target: WorkspaceConnectTarget,
    title: ReactNode,
    description: string,
  ) => {
    const alreadyAdded = existingUrls.has(connectTargetUrl(target));
    return (
      <div
        key={key}
        className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">{title}</div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Button
          size="sm"
          variant={alreadyAdded ? "outline" : "default"}
          disabled={alreadyAdded || attachingKey !== null}
          onClick={() => void handleSelect(key, target)}
        >
          {alreadyAdded ? "Added" : attachingKey === key ? "Adding…" : "Add"}
        </Button>
      </div>
    );
  };

  return (
    <>
      {sharedBanner}
      <div className="space-y-2">
        {!isShared ? (
          fullAccess !== null ? (
            option(
              "full",
              fullAccess,
              <>
                <span className="text-sm font-medium">{FULL_ACCESS_NAME}</span>
                <Badge size="sm" variant="info">
                  Default
                </Badge>
              </>,
              "Every app you can use in this workspace, including apps shared with you later. When signing in, choose this workspace.",
            )
          ) : clients.error !== null ? (
            <p className="text-xs text-destructive">
              Full access is unavailable: {clients.error.message}
            </p>
          ) : null
        ) : null}
        {eligible.map((connection) =>
          option(
            connection.id,
            { kind: "scoped", connection },
            <>
              <span className="truncate text-sm font-medium">{connection.name}</span>
              <Badge size="sm" variant="outline">
                {formatToolModeLabel(connection.toolMode)}
              </Badge>
            </>,
            summarizeConnectionApps(connection, resourceAppsById),
          ),
        )}
        {excluded.length > 0 ? (
          <p className="pt-1 text-xs text-muted-foreground">
            {excluded.length}{" "}
            {excluded.length === 1 ? "other connection is hidden" : "other connections are hidden"}{" "}
            because it uses a private, group-scoped, or personal-account app.
          </p>
        ) : null}
        {connections.length === 0 || (isShared && eligible.length === 0) ? (
          <div className="space-y-2 pt-1">
            <p className="text-xs text-muted-foreground">
              {connections.length === 0
                ? "Create a scoped connection in the Connections tab to limit which apps and tools this environment can reach."
                : "Create a connection using only Everyone apps with shared or credential-free accounts."}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onClose();
                onOpenConnectionsTab();
              }}
            >
              Open Connections tab
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}

export interface AttachEnvironmentOption {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly disabledReason?: string | undefined;
  readonly existingUrls: ReadonlySet<string>;
  readonly takenNames: ReadonlySet<string>;
  readonly onAttach: (server: { name: string; config: McpServerConfig }) => Promise<void>;
}

function AttachEnvironmentRow({
  option,
  target,
  resourceApps,
  busy,
  onBusyChange,
  onDone,
}: {
  readonly option: AttachEnvironmentOption;
  readonly target: WorkspaceConnectTarget;
  readonly resourceApps: readonly GatewayResourceApp[];
  readonly busy: boolean;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onDone: () => void;
}) {
  const isShared = useIsSharedEnvironment(option.environmentId);
  const byId = new Map(resourceApps.map((entry) => [entry.app.id, entry] as const));
  const verdict = evaluateAttachEligibility(target, byId, isShared);
  const alreadyAdded = option.existingUrls.has(connectTargetUrl(target));
  const reason = option.disabledReason ?? (verdict.eligible ? undefined : verdict.reason);
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{option.label}</span>
          {isShared ? (
            <Badge size="sm" variant="outline">
              Shared
            </Badge>
          ) : null}
        </div>
        {reason !== undefined ? <p className="text-xs text-muted-foreground">{reason}</p> : null}
      </div>
      <Button
        size="sm"
        variant={alreadyAdded ? "outline" : "default"}
        disabled={alreadyAdded || reason !== undefined || busy}
        onClick={() => {
          onBusyChange(true);
          void attachChecked(target, resourceApps, isShared, option.takenNames, option.onAttach)
            .then((attached) => {
              if (attached) onDone();
            })
            .finally(() => onBusyChange(false));
        }}
      >
        {alreadyAdded ? "Added" : "Attach"}
      </Button>
    </div>
  );
}

/**
 * Attaches a target chosen on a Connections card. The environment is always chosen here, even
 * when only one is in scope, so a connection never lands somewhere the user did not pick.
 */
export function AttachToEnvironmentDialog({
  target,
  environments,
  onClose,
}: {
  readonly target: WorkspaceConnectTarget | null;
  readonly environments: readonly AttachEnvironmentOption[];
  readonly onClose: () => void;
}) {
  const { workspace } = useFideActiveWorkspace();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Attach {target === null ? "" : connectTargetName(target)} to an environment
          </DialogTitle>
          <DialogDescription>
            The environment signs in once via OAuth after you attach it
            {target?.kind === "full" && workspace
              ? `; choose ${workspace.name} when it asks for a workspace.`
              : "."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {target !== null && workspace ? (
            <AttachEnvironmentList
              key={workspace.publicId}
              workspacePublicId={workspace.publicId}
              target={target}
              environments={environments}
              busy={busy}
              onBusyChange={setBusy}
              onDone={onClose}
            />
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button size="sm" variant="outline" disabled={busy} />}>
            Close
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AttachEnvironmentList({
  workspacePublicId,
  target,
  environments,
  busy,
  onBusyChange,
  onDone,
}: {
  readonly workspacePublicId: string;
  readonly target: WorkspaceConnectTarget;
  readonly environments: readonly AttachEnvironmentOption[];
  readonly busy: boolean;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onDone: () => void;
}) {
  const query = useGatewayQuery(workspacePublicId, gatewayConnectionsAtom(workspacePublicId));
  if (query.error !== null) {
    return (
      <p role="alert" className="py-2 text-sm text-destructive">
        {query.error.message}
      </p>
    );
  }
  if (query.data === null) {
    return <p className="py-4 text-sm text-muted-foreground">Loading…</p>;
  }
  if (environments.length === 0) {
    return (
      <p className="py-2 text-sm text-muted-foreground">
        No environment in the current scope lets you add MCP servers.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {environments.map((option) => (
        <AttachEnvironmentRow
          key={option.environmentId}
          option={option}
          target={target}
          resourceApps={query.data?.resources.apps ?? []}
          busy={busy}
          onBusyChange={onBusyChange}
          onDone={onDone}
        />
      ))}
    </div>
  );
}

interface AddWorkspaceConnectionActionProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly disabledReason?: string | undefined;
  readonly existingUrls: ReadonlySet<string>;
  readonly takenNames: ReadonlySet<string>;
  readonly onAttach: (server: { name: string; config: McpServerConfig }) => Promise<void>;
  readonly onOpenConnectionsTab: () => void;
}

function AddWorkspaceConnectionActionInner({
  environmentId,
  environmentLabel,
  disabledReason,
  existingUrls,
  takenNames,
  onAttach,
  onOpenConnectionsTab,
}: AddWorkspaceConnectionActionProps) {
  const session = useFideSession();
  const convex = useConvexAuth();
  const { workspace } = useFideActiveWorkspace();
  const [open, setOpen] = useState(false);

  if (
    session.isPending ||
    !session.data ||
    convex.isLoading ||
    !convex.isAuthenticated ||
    !workspace
  ) {
    return null;
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabledReason !== undefined}
        title={disabledReason}
        onClick={() => setOpen(true)}
      >
        <Link2Icon className="size-3.5" aria-hidden />
        Workspace connection
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add workspace connection</DialogTitle>
            <DialogDescription>
              Attach Full access or a scoped connection from {workspace.name} to {environmentLabel}.
              The environment signs in once via OAuth.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {open ? (
              <GatewayAttachConnectionBody
                key={workspace.publicId}
                workspacePublicId={workspace.publicId}
                environmentId={environmentId}
                environmentLabel={environmentLabel}
                existingUrls={existingUrls}
                takenNames={takenNames}
                onAttach={onAttach}
                onClose={() => setOpen(false)}
                onOpenConnectionsTab={onOpenConnectionsTab}
              />
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>Close</DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

/**
 * Renders the "Add workspace connection" button next to "Add server" in Settings → Tools → MCP servers.
 * Hidden cleanly for local-only, signed-out, or desktop (`fide://app`) users.
 */
export function AddWorkspaceConnectionAction(props: AddWorkspaceConnectionActionProps) {
  if (!fideCloudAuth || isDesktopAppRuntime()) return null;
  return <AddWorkspaceConnectionActionInner {...props} />;
}
