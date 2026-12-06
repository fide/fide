import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  type EnvironmentId,
  type FideClientProjectEntry,
  type ProjectId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { useMessages } from "gt-react";
import { ChevronRightIcon, CopyIcon } from "lucide-react";
import { useContext, useState, type FormEvent } from "react";

import { runtimeModeConfig, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
import { ITEM_ROW_CLASSNAME } from "~/components/settings/itemRows";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { describeFailure } from "../plugins/pluginScope";
import {
  clientAccessCommandOptions,
  clientAccessList,
  configureClientAccessCommand,
  createClientKeyCommand,
  isUnsupportedClientAccessRpc,
  revokeClientKeyCommand,
} from "./clientCommands";
import { clientApiEndpoint } from "./clientEndpoint";

type ScopeEnvironment = NonNullable<ReturnType<typeof useSettingsScope>["environment"]>;

const useReloadList = (environmentId: EnvironmentId) => {
  const registry = useContext(RegistryContext);
  return () => registry.refresh(clientAccessList({ environmentId, input: {} }));
};

const failureText = (outcome: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => describeFailure(squashAtomCommandFailure(outcome));

/** Settings → Client API: which projects on the scoped environment custom clients can run turns in. */
export function FideClientSettings() {
  const { environment } = useSettingsScope();
  if (environment === null) {
    return (
      <SettingsGroup>
        <SettingsRow
          title="No environment connected"
          description="Connect to an environment to let custom clients reach its projects."
        />
      </SettingsGroup>
    );
  }
  // Drafts and revealed keys belong to one environment, so a scope switch starts fresh.
  return <FideClientEnvironment key={environment.environmentId} environment={environment} />;
}

function FideClientEnvironment({ environment }: { readonly environment: ScopeEnvironment }) {
  const messages = useMessages();
  const environmentId = environment.environmentId;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWrite = canWriteAccess && canOperate;
  const result = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const projects = useProjects()
    .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
    .toSorted((a, b) => a.title.localeCompare(b.title));
  const [openProjectId, setOpenProjectId] = useState<ProjectId | null>(null);

  if (AsyncResult.isFailure(result)) {
    const fideServer = environment.serverConfig?.environment.capabilities.fideServer === true;
    return (
      <SettingsGroup>
        <SettingsRow
          title="Client API unavailable"
          description={
            isUnsupportedClientAccessRpc(result.cause)
              ? fideServer
                ? `Update Fide on ${environment.label} to set up the Client API.`
                : "This environment runs T3 Code. The Client API requires a Fide server."
              : formatEnvironmentQueryError(result.cause, messages)
          }
        />
      </SettingsGroup>
    );
  }
  const entries = AsyncResult.isSuccess(result)
    ? new Map(result.value.projects.map((entry) => [entry.projectId, entry]))
    : null;

  return (
    <div className="flex flex-col gap-6">
      <SettingsSection title="Projects">
        {entries === null ? (
          <SettingsRow title="Loading…" />
        ) : projects.length === 0 ? (
          <SettingsRow
            title="No projects"
            description={`Add a project on ${environment.label} to enable the Client API.`}
          />
        ) : (
          projects.map((project) => {
            const entry = entries.get(project.id);
            const open = openProjectId === project.id;
            return (
              <div key={project.id}>
                <button
                  type="button"
                  aria-expanded={open}
                  className={cn(
                    ITEM_ROW_CLASSNAME,
                    "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  )}
                  onClick={() => setOpenProjectId(open ? null : project.id)}
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {project.title}
                  </span>
                  {entry?.enabled === true ? (
                    <Badge variant="outline">
                      On · {messages(runtimeModeConfig[entry.runtimeMode].label)}
                      {entry.keys.length === 0 ? " · no keys" : ""}
                    </Badge>
                  ) : (
                    <span className="text-xs text-muted-foreground">Off</span>
                  )}
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0 text-muted-foreground transition-transform",
                      open && "rotate-90",
                    )}
                  />
                </button>
                {open ? (
                  <ProjectClientPanel
                    environmentId={environmentId}
                    projectId={project.id}
                    entry={entry}
                    canWrite={canWrite}
                  />
                ) : null}
              </div>
            );
          })
        )}
      </SettingsSection>
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        The Client API lets an external custom client mint short-lived thread tokens and stream
        turns directly from {environment.label} using the project&apos;s default model and the
        permission mode you choose. External client turns run on this environment&apos;s signed-in
        provider account; for multi-user or customer-facing apps, use an API key or commercial
        account whose terms allow it.
      </p>
    </div>
  );
}

function ProjectClientPanel({
  environmentId,
  projectId,
  entry,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly entry: FideClientProjectEntry | undefined;
  readonly canWrite: boolean;
}) {
  const messages = useMessages();
  const runConfigure = useAtomCommand(configureClientAccessCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [enabled, setEnabled] = useState(entry?.enabled ?? false);
  // No default: an operator picks the mode, so no endpoint silently gets Full access.
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode | null>(entry?.runtimeMode ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (runtimeMode === null) {
      setError("Choose a permission mode.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const turnLimitRaw = Number(form.get("turnLimitSeconds") ?? "");
    if (
      !Number.isInteger(turnLimitRaw) ||
      turnLimitRaw < FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS ||
      turnLimitRaw > FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS
    ) {
      setError(
        `Turn limit must be a whole number between ${FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS} and ${FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS} seconds.`,
      );
      return;
    }
    const allowedOrigins = String(form.get("allowedOrigins") ?? "")
      .split(/[\n,]+/)
      .map((origin) => origin.trim())
      .filter((origin) => origin !== "");
    setBusy(true);
    setError(null);
    setSaved(false);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId,
        enabled,
        runtimeMode,
        turnLimitSeconds: turnLimitRaw,
        allowedOrigins,
        ...(entry?.modelSelection === undefined ? {} : { modelSelection: entry.modelSelection }),
      },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    setSaved(true);
    reload();
  }

  const disabled = !canWrite || busy;
  return (
    <div className="flex flex-col gap-4 border-t border-border/60 bg-muted/20 px-3 py-4 sm:px-4">
      {!canWrite ? (
        <p className="text-xs text-muted-foreground">
          Changing Client API settings and keys needs access-management and run permissions on this
          environment.
        </p>
      ) : null}
      <form className="flex flex-col gap-3" aria-busy={busy} onSubmit={(event) => void save(event)}>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Let external custom clients run turns in this project</span>
          <Switch checked={enabled} onCheckedChange={setEnabled} disabled={disabled} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm">Permission mode</span>
            <Select
              value={runtimeMode}
              onValueChange={(value) => setRuntimeMode(value as RuntimeMode)}
              disabled={disabled}
            >
              <SelectTrigger aria-label="Permission mode" className="w-full">
                <SelectValue>
                  {runtimeMode === null
                    ? "Choose…"
                    : messages(runtimeModeConfig[runtimeMode].label)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {runtimeModeOptions.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {messages(runtimeModeConfig[mode].label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <span className="text-xs text-muted-foreground">
              {runtimeMode === "full-access"
                ? "Callers' messages run commands and edit files with no one approving them. Use Full access only on a sandbox that holds nothing else."
                : runtimeMode === null
                  ? "Turns run unattended, and a turn that stops to ask for approval fails."
                  : messages(runtimeModeConfig[runtimeMode].description)}
            </span>
          </div>
          <label className="flex flex-col gap-1.5 text-sm">
            Turn limit (seconds)
            <Input
              name="turnLimitSeconds"
              type="number"
              min={FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}
              max={FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS}
              defaultValue={entry?.turnLimitSeconds ?? FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS}
              required
              disabled={disabled}
            />
            <span className="text-xs text-muted-foreground">
              Interrupts a stalled turn after this many seconds (
              {FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}–{FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS}s).
            </span>
          </label>
        </div>
        <label className="flex flex-col gap-1.5 text-sm">
          Allowed browser origins (CORS)
          <Textarea
            name="allowedOrigins"
            rows={2}
            defaultValue={entry?.allowedOrigins.join("\n") ?? ""}
            placeholder={"https://app.example.com\nhttp://localhost:5173"}
            disabled={disabled}
          />
          <span className="text-xs text-muted-foreground">
            One origin per line (scheme, host, and optional port, no path). Required for browser
            streaming with `@fide-work/client`.
          </span>
        </label>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="outline" disabled={disabled}>
            {busy ? "Saving…" : "Save"}
          </Button>
          {error !== null ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : saved ? (
            <p className="text-sm text-muted-foreground">Saved.</p>
          ) : null}
        </div>
      </form>

      {entry?.enabled === true ? (
        <EndpointRow environmentId={environmentId} projectId={projectId} />
      ) : null}

      {entry !== undefined ? (
        <KeysList environmentId={environmentId} entry={entry} canWrite={canWrite} />
      ) : (
        <p className="text-xs text-muted-foreground">Save these settings to create keys.</p>
      )}
    </div>
  );
}

function EndpointRow({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  if (prepared === null) return null;
  const endpoint = clientApiEndpoint(
    { targetTag: prepared.target._tag, httpBaseUrl: prepared.httpBaseUrl },
    projectId,
  );
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm">Endpoint</span>
      {endpoint.kind === "direct" ? (
        <>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 text-xs">
              {endpoint.url}
            </code>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Copy endpoint URL"
              onClick={() => copyToClipboard(endpoint.url)}
            >
              <CopyIcon aria-hidden className="size-4" />
            </Button>
            {isCopied ? <span className="text-xs text-muted-foreground">Copied</span> : null}
          </div>
          {endpoint.reach !== "public" ? (
            <span className="text-xs text-muted-foreground">
              {endpoint.reach === "loopback"
                ? "This address only works on this computer."
                : "This address only works on your network."}{" "}
              Apps elsewhere need this environment&apos;s public HTTPS address with the same path.
            </span>
          ) : null}
        </>
      ) : (
        <span className="text-xs text-muted-foreground">
          This app reaches the environment through a relay or tunnel, which does not carry the
          Client API. Use the environment&apos;s own address followed by{" "}
          <code>{endpoint.path}</code>.
        </span>
      )}
    </div>
  );
}

function KeysList({
  environmentId,
  entry,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FideClientProjectEntry;
  readonly canWrite: boolean;
}) {
  const runCreate = useAtomCommand(createClientKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeClientKeyCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ name: string; secret: string } | null>(null);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (name === "") return;
    setBusy(true);
    setError(null);
    const outcome = await runCreate({
      environmentId,
      input: { projectId: entry.projectId, name },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    form.reset();
    setRevealed({ name: outcome.value.key.name, secret: outcome.value.secret });
    reload();
  }

  async function revoke(keyId: string, name: string) {
    const confirmed = await requestConfirmDialog(
      `Revoke "${name}"? Apps using this key and any active streams minted by it stop working right away.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setError(null);
    const outcome = await runRevoke({
      environmentId,
      input: { projectId: entry.projectId, keyId },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm">Server API keys</span>
      {entry.keys.length === 0 ? (
        <span className="text-xs text-muted-foreground">
          No keys yet. Your app&apos;s backend needs one to mint short-lived browser thread tokens.
        </span>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
          {entry.keys.map((key) => (
            <li key={key.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{key.name}</span>
              <code className="hidden text-xs text-muted-foreground sm:inline">{key.prefix}…</code>
              <span className="text-xs text-muted-foreground">
                {new Date(key.createdAt).toLocaleDateString()}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!canWrite || busy}
                onClick={() => void revoke(key.id, key.name)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form className="flex items-center gap-2" onSubmit={(event) => void create(event)}>
        <Input
          name="name"
          aria-label="Key name"
          placeholder="Key name, such as the app using it"
          maxLength={100}
          required
          disabled={!canWrite || busy}
          className="min-w-0 flex-1 sm:max-w-64"
        />
        <Button type="submit" variant="outline" disabled={!canWrite || busy}>
          Create key
        </Button>
      </form>
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {revealed !== null ? (
        <RevealedKeyDialog {...revealed} onClose={() => setRevealed(null)} />
      ) : null}
    </div>
  );
}

function RevealedKeyDialog({
  name,
  secret,
  onClose,
}: {
  readonly name: string;
  readonly secret: string;
  readonly onClose: () => void;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Copy your new key</DialogTitle>
          <DialogDescription>
            This is the only time &quot;{name}&quot; is shown. Store it on your app&apos;s server
            (never in browser code); if you lose it, revoke it and create another.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <code className="block break-all rounded-md bg-muted px-3 py-2 text-xs">{secret}</code>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => copyToClipboard(secret)}>
            {isCopied ? "Copied" : "Copy key"}
          </Button>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
