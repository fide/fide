import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthMcpClientAccess,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  FideExternalProtocol,
  type AuthSessionId,
  type EnvironmentId,
  type FideClientThreadVisibility,
  type FideEnvironmentApiKey,
  type FideOAuthGrantSummary,
  type FideProjectA2ACard,
  type ProjectId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { BotIcon, Code2Icon, KeyRoundIcon, PlugIcon } from "lucide-react";
import { type FormEvent, useContext, useState } from "react";

import { openUseInAnotherApp } from "~/components/mcp/useInAnotherAppDialogStore";
import { formatAccessTimestamp } from "~/components/settings/ConnectionsSettings.logic";
import { FoldedSettingsSection } from "~/components/settings/FoldedSettingsSection";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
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
import { useClientSettings } from "~/hooks/useSettings";
import { useProjects } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { describeFailure } from "../plugins/pluginScope";
import {
  clientAccessCommandOptions,
  clientAccessList,
  configureA2ACardCommand,
  createEnvironmentApiKeyCommand,
  isUnsupportedClientAccessRpc,
  revokeEnvironmentApiKeyCommand,
  updateEnvironmentApiKeyCommand,
} from "./clientCommands";
import {
  A2A_DESCRIPTION_MAX_LENGTH,
  A2A_TITLE_MAX_LENGTH,
  ACCESS_LEVEL_LABELS,
  PROTOCOL_LABELS,
  THREAD_VISIBILITY_LABELS,
  changedKeyAccessFields,
  isA2ACardDraftReady,
  keyDraftFromKey,
  keyDraftSettings,
  keyUpdateInput,
  newKeyDraft,
  selectClientProjects,
  type ClientProjectTarget,
  type KeyDraft,
} from "./clientSettings.logic";
import { A2AEndpointRows, KeyEndpointRows } from "./FideEndpointRows";
import { KeyModelPicker } from "./FideKeyModelPicker";

const PROTOCOL_ICONS = { mcp: PlugIcon, sdk: Code2Icon, a2a: BotIcon } as const;

const failureText = (outcome: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => describeFailure(squashAtomCommandFailure(outcome));

function describeProjectIds(
  projectIds: ReadonlyArray<ProjectId> | null,
  projectTitles: ReadonlyMap<ProjectId, string>,
): string {
  if (projectIds === null) return "All projects";
  if (projectIds.length === 0) return "No projects (inactive)";
  if (projectIds.length === 1) {
    const id = projectIds[0]!;
    return projectTitles.get(id) ?? id;
  }
  const names = projectIds.map((id) => projectTitles.get(id) ?? id);
  return names.length <= 2 ? names.join(", ") : `${names.length} projects`;
}

function describeKeyScope(
  key: FideEnvironmentApiKey,
  projectTitles: ReadonlyMap<ProjectId, string>,
): string {
  return key.scope.kind === "environment"
    ? "All projects"
    : describeProjectIds(key.scope.projectIds, projectTitles);
}

export interface ExternalAccessSession {
  readonly sessionId: AuthSessionId;
  readonly label: string;
}

function summarizeExternalAccess(
  enabledCardCount: number,
  oauthGrantCount: number,
  keyCount: number,
): string {
  const parts: string[] = [];
  if (enabledCardCount > 0) {
    parts.push(enabledCardCount === 1 ? "1 Agent Card" : `${enabledCardCount} Agent Cards`);
  }
  if (oauthGrantCount > 0) {
    parts.push(oauthGrantCount === 1 ? "1 OAuth app" : `${oauthGrantCount} OAuth apps`);
  }
  if (keyCount > 0) {
    parts.push(keyCount === 1 ? "1 API key" : `${keyCount} API keys`);
  }
  return parts.length === 0 ? "None" : parts.join(" · ");
}

function FieldLabel({ children }: { readonly children: string }) {
  return <span className="text-xs font-medium text-foreground">{children}</span>;
}

function EnvironmentApiKeyFormFields({
  environmentId,
  draft,
  onChange,
  projects,
  disabled,
  showEnabled,
  accessWarning,
  error,
}: {
  readonly environmentId: EnvironmentId;
  readonly draft: KeyDraft;
  readonly onChange: (patch: Partial<KeyDraft>) => void;
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly disabled: boolean;
  /** Edit only: a new key is always created enabled. */
  readonly showEnabled: boolean;
  readonly accessWarning?: string | null;
  readonly error: string | null;
}) {
  const sdkSelected = draft.protocols.includes("sdk");
  const modelProjectIds =
    draft.scopeMode === "projects" && draft.projectIds.length > 0
      ? draft.projectIds
      : projects.map((project) => project.projectId);

  function toggleProtocol(protocol: FideExternalProtocol, checked: boolean) {
    onChange({
      protocols: FideExternalProtocol.literals.filter((candidate) =>
        candidate === protocol ? checked : draft.protocols.includes(candidate),
      ),
    });
  }

  function toggleProject(projectId: ProjectId, checked: boolean) {
    onChange({
      projectIds: checked
        ? draft.projectIds.includes(projectId)
          ? draft.projectIds
          : [...draft.projectIds, projectId]
        : draft.projectIds.filter((id) => id !== projectId),
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-1.5">
        <FieldLabel>Key name</FieldLabel>
        <Input
          aria-label="Key name"
          value={draft.name}
          onChange={(event) => onChange({ name: event.target.value })}
          placeholder="e.g. Production backend"
          maxLength={100}
          required
          autoFocus
          disabled={disabled}
        />
      </div>

      {showEnabled ? (
        <label className="flex items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2.5">
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">Enabled</span>
            <span className="text-xs text-muted-foreground">
              A disabled key is rejected on every protocol and ends its open streams, but is kept.
            </span>
          </span>
          <Switch
            checked={draft.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) => onChange({ enabled })}
          />
        </label>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <FieldLabel>Protocols</FieldLabel>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {FideExternalProtocol.literals.map((protocol) => (
            <label key={protocol} className="flex items-center gap-1.5 text-xs text-foreground">
              <Checkbox
                checked={draft.protocols.includes(protocol)}
                onCheckedChange={(checked) => toggleProtocol(protocol, checked === true)}
                disabled={disabled}
              />
              <span>{PROTOCOL_LABELS[protocol]}</span>
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          A key authenticates only on the protocols checked here.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <FieldLabel>Projects</FieldLabel>
          <Select
            value={draft.scopeMode}
            onValueChange={(value) => onChange({ scopeMode: value as KeyDraft["scopeMode"] })}
            disabled={disabled}
          >
            <SelectTrigger size="sm" aria-label="Projects">
              <SelectValue>
                {draft.scopeMode === "environment" ? "All projects" : "Selected projects"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="projects">Selected projects</SelectItem>
              <SelectItem value="environment">All projects</SelectItem>
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <FieldLabel>Permissions</FieldLabel>
          <Select
            value={draft.accessLevel}
            onValueChange={(value) => onChange({ accessLevel: value as AuthMcpClientAccess })}
            disabled={disabled}
          >
            <SelectTrigger size="sm" aria-label="Permissions">
              <SelectValue>{ACCESS_LEVEL_LABELS[draft.accessLevel]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {AuthMcpClientAccess.literals.map((level) => (
                <SelectItem key={level} value={level}>
                  {ACCESS_LEVEL_LABELS[level]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <FieldLabel>Threads</FieldLabel>
          <Select
            value={draft.threadVisibility}
            onValueChange={(value) =>
              onChange({ threadVisibility: value as FideClientThreadVisibility })
            }
            disabled={disabled}
          >
            <SelectTrigger size="sm" aria-label="Threads">
              <SelectValue>{THREAD_VISIBILITY_LABELS[draft.threadVisibility]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="own-threads">Own threads</SelectItem>
              <SelectItem value="all-threads">All threads</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>

      {accessWarning ? (
        <p
          role="status"
          className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground"
        >
          {accessWarning}
        </p>
      ) : null}

      {draft.scopeMode === "projects" ? (
        <div className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2.5">
          <FieldLabel>Allowed projects</FieldLabel>
          {projects.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              No projects on this environment yet.
            </span>
          ) : (
            <div className="flex flex-wrap gap-3">
              {projects.map((project) => (
                <label
                  key={project.projectId}
                  className="flex items-center gap-1.5 text-xs text-foreground"
                >
                  <Checkbox
                    checked={draft.projectIds.includes(project.projectId)}
                    onCheckedChange={(checked) =>
                      toggleProject(project.projectId, checked === true)
                    }
                    disabled={disabled}
                  />
                  <span>{project.title}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <FieldLabel>Turn limit (seconds)</FieldLabel>
        <Input
          aria-label="Turn limit in seconds"
          type="number"
          min={FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}
          max={FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS}
          value={draft.turnLimitSeconds}
          onChange={(event) => onChange({ turnLimitSeconds: event.target.value })}
          required
          disabled={disabled}
          className="w-32"
        />
        <p className="text-xs text-muted-foreground">
          Seconds before an unattended turn this key starts is interrupted.
        </p>
      </div>

      {sdkSelected ? (
        <div className="flex flex-col gap-1.5">
          <FieldLabel>Allowed browser origins (CORS)</FieldLabel>
          <Textarea
            aria-label="Allowed browser origins"
            rows={2}
            value={draft.allowedOriginsText}
            onChange={(event) => onChange({ allowedOriginsText: event.target.value })}
            placeholder={"https://app.example.com\nhttp://localhost:5173"}
            disabled={disabled}
          />
          <p className="text-xs text-muted-foreground">
            One origin per line. Browsers may call the Client SDK routes with this key only from
            these origins.
          </p>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <FieldLabel>Model</FieldLabel>
        <KeyModelPicker
          environmentId={environmentId}
          projectIds={modelProjectIds}
          value={draft.modelSelection}
          onChange={(modelSelection) => onChange({ modelSelection })}
          disabled={disabled}
        />
        <p className="text-xs text-muted-foreground">
          Overrides each project&apos;s default model for turns this key starts.
        </p>
      </div>

      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function FideEnvironmentApiKeyEditDialog({
  environmentId,
  apiKey,
  onClose,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly apiKey: FideEnvironmentApiKey | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  return (
    <Dialog
      open={apiKey !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-xl sm:h-[min(40rem,calc(100dvh-4rem))]">
        {apiKey !== null ? (
          <EditKeyForm
            key={apiKey.id}
            environmentId={environmentId}
            apiKey={apiKey}
            onClose={onClose}
            onSaved={onSaved}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function EditKeyForm({
  environmentId,
  apiKey,
  onClose,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly apiKey: FideEnvironmentApiKey;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const allProjects = useProjects();
  const projects = selectClientProjects(allProjects, environmentId);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const runUpdate = useAtomCommand(updateEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeEnvironmentApiKeyCommand, clientAccessCommandOptions);

  const [draft, setDraft] = useState(() => keyDraftFromKey(apiKey));
  const [busyAction, setBusyAction] = useState<"save" | "revoke" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = busyAction !== null;

  const changedFields = changedKeyAccessFields(apiKey, draft);
  const changedSummary =
    changedFields.length <= 1
      ? (changedFields[0] ?? "")
      : changedFields.length === 2
        ? `${changedFields[0]} and ${changedFields[1]}`
        : `${changedFields.slice(0, -1).join(", ")}, and ${changedFields[changedFields.length - 1]}`;
  const accessWarningMessage =
    changedFields.length > 0
      ? `Reducing ${changedSummary} disconnects active streams using this key.`
      : null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = keyDraftSettings(draft);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    if (accessWarningMessage !== null) {
      const confirmed = await requestConfirmDialog(
        `Save changes to "${result.settings.name}"? ${accessWarningMessage} The key secret does not change.`,
      );
      if (confirmed !== true) return;
    }
    setBusyAction("save");
    setError(null);
    const outcome = await runUpdate({
      environmentId,
      input: { keyId: apiKey.id, ...result.settings },
    });
    setBusyAction(null);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    onSaved();
    onClose();
  }

  async function handleRevoke() {
    const confirmed = await requestConfirmDialog(
      `Revoke "${apiKey.name}"? Any apps or scripts using this key stop immediately and active runs it started are interrupted.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusyAction("revoke");
    setError(null);
    const outcome = await runRevoke({ environmentId, input: { keyId: apiKey.id } });
    setBusyAction(null);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void handleSubmit(event)}>
      <DialogHeader>
        <DialogTitle>Edit Environment API key</DialogTitle>
        <DialogDescription>
          Update this key’s name, protocols, or access limits. The key secret does not change.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <EnvironmentApiKeyFormFields
            environmentId={environmentId}
            draft={draft}
            onChange={(patch) => {
              setDraft((current) => ({ ...current, ...patch }));
              setError(null);
            }}
            projects={projects}
            disabled={busy}
            showEnabled
            accessWarning={accessWarningMessage}
            error={error}
          />
          {apiKey.protocols.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <FieldLabel>Endpoints</FieldLabel>
              <KeyEndpointRows
                environmentId={environmentId}
                protocols={apiKey.protocols}
                projectIds={apiKey.scope.kind === "environment" ? null : apiKey.scope.projectIds}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <code className="font-mono text-foreground/80">{apiKey.prefix}…</code>
            <span aria-hidden>·</span>
            <span>Created {formatAccessTimestamp(apiKey.createdAt, timestampFormat)}</span>
            <span aria-hidden>·</span>
            <span>
              {apiKey.lastUsedAt !== undefined
                ? `Last used ${formatAccessTimestamp(apiKey.lastUsedAt, timestampFormat)}`
                : "Never used"}
            </span>
          </div>
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button
          type="button"
          variant="destructive-outline"
          className="sm:mr-auto"
          disabled={busy}
          onClick={() => void handleRevoke()}
        >
          {busyAction === "revoke" ? "Revoking…" : "Revoke key"}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || draft.name.trim() === ""}>
          {busyAction === "save" ? "Saving…" : "Save changes"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function CreateKeyDialog({
  environmentId,
  projects,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly onCreated: () => void;
}) {
  const runCreate = useAtomCommand(createEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<KeyDraft>(() => newKeyDraft([]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{
    readonly name: string;
    readonly secret: string;
  } | null>(null);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    setRevealed(null);
    setError(null);
    if (next) {
      setDraft(newKeyDraft(projects.length === 1 ? [projects[0]!.projectId] : []));
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = keyDraftSettings(draft);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await runCreate({ environmentId, input: result.settings });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    setRevealed({ name: outcome.value.key.name, secret: outcome.value.secret });
    onCreated();
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button size="xs" variant="outline">
            <KeyRoundIcon className="size-3" />
            Create API key
          </Button>
        }
      />
      <DialogPopup className="max-w-xl sm:h-[min(40rem,calc(100dvh-4rem))]">
        {revealed !== null ? (
          <>
            <DialogHeader>
              <DialogTitle>Copy your new key “{revealed.name}”</DialogTitle>
              <DialogDescription>
                Shown once. Store it on your server and never embed it in browser code.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md border border-border/60 bg-muted/40 px-2.5 py-2 font-mono text-xs text-foreground">
                  {revealed.secret}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(revealed.secret)}
                >
                  {isCopied ? "Copied" : "Copy key"}
                </Button>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button type="button" onClick={() => handleOpenChange(false)}>
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => void handleCreate(event)}
          >
            <DialogHeader>
              <DialogTitle>Create Environment API key</DialogTitle>
              <DialogDescription>
                Create a key for a script or app that connects to this environment.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <EnvironmentApiKeyFormFields
                environmentId={environmentId}
                draft={draft}
                onChange={(patch) => {
                  setDraft((current) => ({ ...current, ...patch }));
                  setError(null);
                }}
                projects={projects}
                disabled={busy}
                showEnabled={false}
                error={error}
              />
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => handleOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy || draft.name.trim() === ""}>
                {busy ? "Creating…" : "Create key"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}

export function FideExternalAccessSection({
  environmentId,
  canRead,
  canWrite,
  sessions,
  revokingSessionId,
  onRevokeSession,
}: {
  readonly environmentId: EnvironmentId;
  readonly canRead: boolean;
  readonly canWrite: boolean;
  readonly sessions: ReadonlyArray<ExternalAccessSession>;
  readonly revokingSessionId: string | null;
  readonly onRevokeSession: (sessionId: AuthSessionId) => void;
}) {
  const isFideServer = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.fideServer === true,
  );
  if (!isFideServer) {
    return (
      <FoldedSettingsSection
        id="external-access"
        title="External access"
        control={
          canWrite ? (
            <Button size="xs" variant="default" onClick={() => openUseInAnotherApp(environmentId)}>
              <PlugIcon className="size-3" />
              Connect an app
            </Button>
          ) : undefined
        }
      >
        <p className="px-3 py-3.5 text-xs text-muted-foreground sm:px-4">
          Connect AI tools to this environment via MCP.
        </p>
      </FoldedSettingsSection>
    );
  }
  return (
    <FideExternalAccessContent
      environmentId={environmentId}
      canRead={canRead}
      canWrite={canWrite}
      sessions={sessions}
      revokingSessionId={revokingSessionId}
      onRevokeSession={onRevokeSession}
    />
  );
}

function FideExternalAccessContent({
  environmentId,
  canRead,
  canWrite,
  sessions,
  revokingSessionId,
  onRevokeSession,
}: {
  readonly environmentId: EnvironmentId;
  readonly canRead: boolean;
  readonly canWrite: boolean;
  readonly sessions: ReadonlyArray<ExternalAccessSession>;
  readonly revokingSessionId: string | null;
  readonly onRevokeSession: (sessionId: AuthSessionId) => void;
}) {
  const messages = useMessages();
  const registry = useContext(RegistryContext);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const listResult = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const allProjects = useProjects();
  const projects = selectClientProjects(allProjects, environmentId);
  const runUpdate = useAtomCommand(updateEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const runConfigureCard = useAtomCommand(configureA2ACardCommand, clientAccessCommandOptions);

  const [editingKey, setEditingKey] = useState<FideEnvironmentApiKey | null>(null);
  const [editingCard, setEditingCard] = useState<FideProjectA2ACard | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const listError =
    canRead && AsyncResult.isFailure(listResult)
      ? isUnsupportedClientAccessRpc(listResult.cause)
        ? "Update Fide on this environment to manage external access and API keys."
        : formatEnvironmentQueryError(listResult.cause, messages)
      : null;
  const keys: ReadonlyArray<FideEnvironmentApiKey> =
    canRead && AsyncResult.isSuccess(listResult) ? listResult.value.keys : [];
  const oauthGrants: ReadonlyArray<FideOAuthGrantSummary> =
    canRead && AsyncResult.isSuccess(listResult) ? (listResult.value.oauthGrants ?? []) : [];
  const projectTitles = new Map<ProjectId, string>(projects.map((p) => [p.projectId, p.title]));
  const a2aCards: ReadonlyArray<FideProjectA2ACard> =
    canRead && AsyncResult.isSuccess(listResult)
      ? listResult.value.a2aCards
          .filter((card) => projectTitles.has(card.projectId))
          .toSorted((left, right) =>
            (projectTitles.get(left.projectId) ?? left.projectId).localeCompare(
              projectTitles.get(right.projectId) ?? right.projectId,
            ),
          )
      : [];
  const sessionsById = new Map<string, ExternalAccessSession>(
    sessions.map((session) => [session.sessionId, session]),
  );
  const reload = () => registry.refresh(clientAccessList({ environmentId, input: {} }));
  const busy = pendingId !== null;

  async function handleToggleCard(card: FideProjectA2ACard, enabled: boolean) {
    setPendingId(`card:${card.projectId}`);
    setActionError(null);
    const outcome = await runConfigureCard({
      environmentId,
      input: { ...card, enabled },
    });
    setPendingId(null);
    if (outcome._tag === "Failure") {
      setActionError(failureText(outcome));
      return;
    }
    reload();
  }

  async function handleToggleKey(key: FideEnvironmentApiKey, enabled: boolean) {
    setPendingId(`key:${key.id}`);
    setActionError(null);
    const outcome = await runUpdate({ environmentId, input: keyUpdateInput(key, { enabled }) });
    setPendingId(null);
    if (outcome._tag === "Failure") {
      setActionError(failureText(outcome));
      return;
    }
    reload();
  }

  async function handleRevoke(key: FideEnvironmentApiKey) {
    const confirmed = await requestConfirmDialog(
      `Revoke "${key.name}"? Any apps or scripts using this key stop immediately and active runs it started are interrupted.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setPendingId(`key:${key.id}`);
    setActionError(null);
    const outcome = await runRevoke({ environmentId, input: { keyId: key.id } });
    setPendingId(null);
    if (outcome._tag === "Failure") {
      setActionError(failureText(outcome));
      return;
    }
    reload();
  }

  const headerControls = canWrite ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <CreateKeyDialog environmentId={environmentId} projects={projects} onCreated={reload} />
      <Button size="xs" variant="default" onClick={() => openUseInAnotherApp(environmentId)}>
        <PlugIcon className="size-3" />
        Connect an app
      </Button>
    </div>
  ) : undefined;

  return (
    <>
      <FoldedSettingsSection
        id="external-access"
        title="External access"
        summary={
          !canRead
            ? null
            : listError !== null
              ? "Unavailable"
              : AsyncResult.isSuccess(listResult)
                ? summarizeExternalAccess(
                    a2aCards.filter((card) => card.enabled).length,
                    oauthGrants.length,
                    keys.length,
                  )
                : null
        }
        control={headerControls}
      >
        <ScrollArea scrollFade chainVerticalScroll className="max-h-[26rem]">
          <div className="flex flex-col gap-4 px-3 py-3.5 sm:px-4">
            {!canRead ? (
              <p className="text-xs text-muted-foreground">
                This connection can configure external access but cannot view existing OAuth apps or
                API keys.
              </p>
            ) : listError !== null ? (
              <p role="alert" className="text-xs text-destructive">
                {listError}
              </p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-muted-foreground">A2A Agent Cards</div>
                    <p className="text-xs text-muted-foreground">
                      Each project publishes its own Agent Card, independent of the Client SDK.
                      Callers authenticate with an API key or OAuth.
                    </p>
                  </div>
                  {a2aCards.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No Agent Cards yet. Connect an app and choose A2A to publish one.
                    </p>
                  ) : (
                    <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
                      {a2aCards.map((card) => {
                        const projectTitle = projectTitles.get(card.projectId) ?? card.projectId;
                        const pending = pendingId === `card:${card.projectId}`;
                        return (
                          <li
                            key={`card:${card.projectId}`}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-medium">{projectTitle}</span>
                                {card.enabled ? (
                                  <Badge variant="info" size="sm">
                                    <BotIcon />
                                    A2A
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" size="sm">
                                    Off
                                  </Badge>
                                )}
                              </div>
                              <div className="mt-1 truncate text-xs text-muted-foreground">
                                Agent: {card.title}
                                {card.requireAuthForCard ? " · Card requires auth" : ""}
                              </div>
                            </div>
                            {canWrite ? (
                              <div className="flex shrink-0 items-center gap-2">
                                <Switch
                                  aria-label={`Publish the A2A Agent Card for ${projectTitle}`}
                                  checked={card.enabled}
                                  disabled={busy}
                                  onCheckedChange={(checked) =>
                                    void handleToggleCard(card, checked)
                                  }
                                />
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busy || pending}
                                  onClick={() => setEditingCard(card)}
                                >
                                  Edit
                                </Button>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      Apps &amp; API keys
                    </div>
                    <p className="text-xs text-muted-foreground">
                      An API key authenticates only on the protocols it lists: MCP, Client SDK, or
                      A2A.
                    </p>
                  </div>
                  {oauthGrants.length === 0 && keys.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No external apps or API keys yet. Connect an app to get started, or create an
                      API key for a script.
                    </p>
                  ) : (
                    <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
                      {oauthGrants.map((grant) => {
                        const session = sessionsById.get(grant.sessionId);
                        const label = session?.label ?? grant.sessionId;
                        const revoking =
                          session !== undefined && revokingSessionId === session.sessionId;
                        return (
                          <li
                            key={`oauth:${grant.sessionId}`}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                          >
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium">{label}</span>
                              <Badge variant="info" size="sm">
                                <PlugIcon />
                                {grant.protocol === "a2a" ? "A2A" : "MCP"}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                OAuth app
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {describeProjectIds(grant.projectIds, projectTitles)}
                              </Badge>
                            </div>
                            {session !== undefined ? (
                              <div className="flex shrink-0 items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive-outline"
                                  disabled={!canWrite || busy || revoking}
                                  onClick={() => onRevokeSession(session.sessionId)}
                                >
                                  {revoking ? "Revoking…" : "Revoke"}
                                </Button>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                      {keys.map((key) => (
                        <li
                          key={`key:${key.id}`}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="truncate font-medium">{key.name}</span>
                              {key.protocols.map((protocol) => {
                                const Icon = PROTOCOL_ICONS[protocol];
                                return (
                                  <Badge key={protocol} variant="info" size="sm">
                                    <Icon />
                                    {PROTOCOL_LABELS[protocol]}
                                  </Badge>
                                );
                              })}
                              <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                                <span>
                                  Created {formatAccessTimestamp(key.createdAt, timestampFormat)}
                                </span>
                                <span aria-hidden>·</span>
                                <span>
                                  {key.lastUsedAt !== undefined
                                    ? `Last used ${formatAccessTimestamp(key.lastUsedAt, timestampFormat)}`
                                    : "Never used"}
                                </span>
                              </div>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <Badge variant="outline" size="sm">
                                {describeKeyScope(key, projectTitles)}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {ACCESS_LEVEL_LABELS[key.accessLevel]}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {THREAD_VISIBILITY_LABELS[key.threadVisibility]}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {key.turnLimitSeconds}s
                              </Badge>
                              {key.protocols.includes("sdk") ? (
                                <Badge variant="outline" size="sm">
                                  {key.allowedOrigins.length === 1
                                    ? "1 CORS origin"
                                    : `${key.allowedOrigins.length} CORS origins`}
                                </Badge>
                              ) : null}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {canWrite ? (
                              <Switch
                                aria-label={`Enable ${key.name}`}
                                checked={key.enabled}
                                disabled={busy}
                                onCheckedChange={(checked) => void handleToggleKey(key, checked)}
                              />
                            ) : !key.enabled ? (
                              <Badge variant="outline" size="sm">
                                Off
                              </Badge>
                            ) : null}
                            {canWrite ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => setEditingKey(key)}
                              >
                                Edit
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive-outline"
                              disabled={!canWrite || busy}
                              onClick={() => void handleRevoke(key)}
                            >
                              Revoke
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}

            {actionError !== null ? (
              <p role="alert" className="text-xs text-destructive">
                {actionError}
              </p>
            ) : null}
          </div>
        </ScrollArea>
      </FoldedSettingsSection>

      <FideEnvironmentApiKeyEditDialog
        environmentId={environmentId}
        apiKey={editingKey}
        onClose={() => setEditingKey(null)}
        onSaved={reload}
      />

      <FideA2ACardEditDialog
        environmentId={environmentId}
        card={editingCard}
        projectTitle={
          editingCard === null
            ? ""
            : (projectTitles.get(editingCard.projectId) ?? editingCard.projectId)
        }
        onClose={() => setEditingCard(null)}
        onSaved={reload}
      />
    </>
  );
}

function FideA2ACardEditDialog({
  environmentId,
  card,
  projectTitle,
  onClose,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: FideProjectA2ACard | null;
  readonly projectTitle: string;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  return (
    <Dialog open={card !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        {card !== null ? (
          <A2ACardEditForm
            key={card.projectId}
            environmentId={environmentId}
            card={card}
            projectTitle={projectTitle}
            onClose={onClose}
            onSaved={onSaved}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function A2ACardEditForm({
  environmentId,
  card,
  projectTitle,
  onClose,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: FideProjectA2ACard;
  readonly projectTitle: string;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const runConfigure = useAtomCommand(configureA2ACardCommand, clientAccessCommandOptions);
  const [enabled, setEnabled] = useState(card.enabled);
  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description);
  const [requireAuthForCard, setRequireAuthForCard] = useState(card.requireAuthForCard);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = isA2ACardDraftReady({ title, description, requireAuthForCard });

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) {
      setError("Enter an agent name and a description within the length limits.");
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId: card.projectId,
        enabled,
        title: title.trim(),
        description: description.trim(),
        requireAuthForCard,
      },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex min-h-0 flex-1 flex-col">
      <DialogHeader>
        <DialogTitle>A2A Agent Card · {projectTitle}</DialogTitle>
        <DialogDescription>
          The Agent Card describes this project to A2A clients. Who may call it, and with which
          limits, is set on API keys.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <label className="flex items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2.5">
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">Publish Agent Card</span>
              <span className="text-xs text-muted-foreground">
                A2A is served for this project exactly while this is on.
              </span>
            </span>
            <Switch checked={enabled} disabled={busy} onCheckedChange={setEnabled} />
          </label>

          <label className="block space-y-1.5">
            <FieldLabel>Agent name</FieldLabel>
            <Input
              value={title}
              maxLength={A2A_TITLE_MAX_LENGTH}
              required
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="block space-y-1.5">
            <FieldLabel>Agent description</FieldLabel>
            <Textarea
              rows={3}
              value={description}
              maxLength={A2A_DESCRIPTION_MAX_LENGTH}
              required
              disabled={busy}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={requireAuthForCard}
              disabled={busy}
              onCheckedChange={(checked) => setRequireAuthForCard(checked === true)}
            />
            <span>Require authentication to read the Agent Card</span>
          </label>

          <div className="flex flex-col gap-1.5">
            <FieldLabel>URLs</FieldLabel>
            <A2AEndpointRows environmentId={environmentId} projectIds={[card.projectId]} />
          </div>

          {error !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !ready}>
          {busy ? "Saving…" : "Save changes"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Settings → Projects (project scope): links to External access in Sharing & access for each
 * environment this project lives on, where its apps and keys are set up and managed.
 */
export function FideProjectExternalAccessSection() {
  const { scope, connectedEnvironments } = useSettingsScope();
  if (scope.kind !== "project" && scope.kind !== "checkout") return null;

  const byId = new Map(connectedEnvironments.map((env) => [env.environmentId, env]));
  const environments = [...new Set(scope.members.map((member) => member.environmentId))].flatMap(
    (environmentId) => {
      const environment = byId.get(environmentId);
      return environment ? [environment] : [];
    },
  );

  if (environments.length === 0) return null;
  const multiple = environments.length > 1;

  return (
    <SettingsSection title="External access">
      {environments.map((environment) => {
        const isFideServer = environment.serverConfig?.environment.capabilities.fideServer === true;
        return (
          <SettingsRow
            key={environment.environmentId}
            title={multiple ? `Sharing & access (${environment.label})` : "Sharing & access"}
            description={
              isFideServer
                ? "Publish A2A Agent Cards, set up the Client SDK or MCP, and manage API keys for this environment."
                : "Connect AI tools to this environment via MCP."
            }
            control={
              <Button
                size="sm"
                variant="outline"
                render={
                  <Link
                    to="/settings/access"
                    search={{ machine: environment.environmentId }}
                    hash="external-access"
                  />
                }
              >
                <PlugIcon className="size-3.5" />
                Open
              </Button>
            }
          />
        );
      })}
    </SettingsSection>
  );
}
