import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthMcpClientAccess,
  type AuthSessionId,
  type EnvironmentId,
  type FideClientThreadVisibility,
  type FideEnvironmentApiKey,
  type FideOAuthGrantSummary,
  type ProjectId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { KeyRoundIcon, PlugIcon } from "lucide-react";
import { type FormEvent, useContext, useState } from "react";

import { openUseInAnotherApp } from "~/components/mcp/useInAnotherAppDialogStore";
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
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useProjects } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { describeFailure } from "../plugins/pluginScope";
import {
  clientAccessCommandOptions,
  clientAccessList,
  createEnvironmentApiKeyCommand,
  isUnsupportedClientAccessRpc,
  revokeEnvironmentApiKeyCommand,
  updateEnvironmentApiKeyCommand,
} from "./clientCommands";
import { selectClientProjects, type ClientProjectTarget } from "./clientSettings.logic";

const ACCESS_LABELS: Record<AuthMcpClientAccess, string> = {
  "read-only": "Read only",
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

const VISIBILITY_LABELS: Record<FideClientThreadVisibility, string> = {
  "own-threads": "Own threads",
  "all-threads": "All threads",
};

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

function summarizeExternalAccess(keyCount: number, oauthGrantCount: number): string {
  if (keyCount === 0 && oauthGrantCount === 0) return "None";
  const parts: string[] = [];
  if (oauthGrantCount > 0) {
    parts.push(oauthGrantCount === 1 ? "1 OAuth app" : `${oauthGrantCount} OAuth apps`);
  }
  if (keyCount > 0) {
    parts.push(keyCount === 1 ? "1 API key" : `${keyCount} API keys`);
  }
  return parts.join(" · ");
}

function EnvironmentApiKeyFormFields({
  name,
  onNameChange,
  scopeMode,
  onScopeModeChange,
  selectedProjectIds,
  onToggleProject,
  accessLevel,
  onAccessLevelChange,
  threadVisibility,
  onThreadVisibilityChange,
  projects,
  disabled,
  error,
}: {
  readonly name: string;
  readonly onNameChange: (value: string) => void;
  readonly scopeMode: "environment" | "projects";
  readonly onScopeModeChange: (value: "environment" | "projects") => void;
  readonly selectedProjectIds: ReadonlyArray<ProjectId>;
  readonly onToggleProject: (projectId: ProjectId, checked: boolean) => void;
  readonly accessLevel: AuthMcpClientAccess;
  readonly onAccessLevelChange: (value: AuthMcpClientAccess) => void;
  readonly threadVisibility: FideClientThreadVisibility;
  readonly onThreadVisibilityChange: (value: FideClientThreadVisibility) => void;
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly disabled: boolean;
  readonly error: string | null;
}) {
  return (
    <div className="space-y-4">
      <label className="block">
        <span className="mb-1.5 block text-xs font-medium text-foreground">Key name</span>
        <Input
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder="e.g. Production backend"
          maxLength={100}
          required
          autoFocus
          disabled={disabled}
        />
      </label>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-foreground">Projects</span>
          <Select
            value={scopeMode}
            onValueChange={(value) => onScopeModeChange(value as "environment" | "projects")}
            disabled={disabled}
          >
            <SelectTrigger size="sm" aria-label="Projects">
              <SelectValue>
                {scopeMode === "environment" ? "All projects" : "Selected projects"}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="projects">Selected projects</SelectItem>
              <SelectItem value="environment">All projects</SelectItem>
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-foreground">Permissions</span>
          <Select
            value={accessLevel}
            onValueChange={(value) => onAccessLevelChange(value as AuthMcpClientAccess)}
            disabled={disabled}
          >
            <SelectTrigger size="sm" aria-label="Permissions">
              <SelectValue>{ACCESS_LABELS[accessLevel]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {AuthMcpClientAccess.literals.map((level) => (
                <SelectItem key={level} value={level}>
                  {ACCESS_LABELS[level]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-foreground">Threads</span>
          <Select
            value={threadVisibility}
            onValueChange={(value) => onThreadVisibilityChange(value as FideClientThreadVisibility)}
            disabled={disabled}
          >
            <SelectTrigger size="sm" aria-label="Threads">
              <SelectValue>{VISIBILITY_LABELS[threadVisibility]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="own-threads">Own threads</SelectItem>
              <SelectItem value="all-threads">All threads</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      </div>

      {scopeMode === "projects" ? (
        <div className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2.5">
          <span className="text-xs font-medium text-foreground">Allowed projects</span>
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
                    checked={selectedProjectIds.includes(project.projectId)}
                    onCheckedChange={(checked) =>
                      onToggleProject(project.projectId, checked === true)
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
      <DialogPopup className="max-w-xl">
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
  const runUpdate = useAtomCommand(updateEnvironmentApiKeyCommand, clientAccessCommandOptions);

  const [name, setName] = useState(apiKey.name);
  const [scopeMode, setScopeMode] = useState<"environment" | "projects">(apiKey.scope.kind);
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<ProjectId>>(
    apiKey.scope.kind === "projects" ? apiKey.scope.projectIds : [],
  );
  const [accessLevel, setAccessLevel] = useState<AuthMcpClientAccess>(apiKey.accessLevel);
  const [threadVisibility, setThreadVisibility] = useState<FideClientThreadVisibility>(
    apiKey.threadVisibility,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleProject(projectId: ProjectId, checked: boolean) {
    setSelectedProjectIds((current) =>
      checked
        ? current.includes(projectId)
          ? current
          : [...current, projectId]
        : current.filter((id) => id !== projectId),
    );
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === "") return;
    if (scopeMode === "projects" && selectedProjectIds.length === 0) {
      setError("Select at least one project, or switch Projects to All projects.");
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await runUpdate({
      environmentId,
      input: {
        keyId: apiKey.id,
        name: trimmed,
        scope:
          scopeMode === "environment"
            ? { kind: "environment" }
            : { kind: "projects", projectIds: [...selectedProjectIds] },
        threadVisibility,
        accessLevel,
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
    <form onSubmit={(event) => void handleSubmit(event)}>
      <DialogHeader>
        <DialogTitle>Edit Environment API key</DialogTitle>
        <DialogDescription>
          Changing projects, permissions, or thread visibility disconnects active streams using this
          key. The key secret does not change.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <EnvironmentApiKeyFormFields
          name={name}
          onNameChange={(value) => {
            setName(value);
            setError(null);
          }}
          scopeMode={scopeMode}
          onScopeModeChange={(value) => {
            setScopeMode(value);
            setError(null);
          }}
          selectedProjectIds={selectedProjectIds}
          onToggleProject={toggleProject}
          accessLevel={accessLevel}
          onAccessLevelChange={(value) => {
            setAccessLevel(value);
            setError(null);
          }}
          threadVisibility={threadVisibility}
          onThreadVisibilityChange={(value) => {
            setThreadVisibility(value);
            setError(null);
          }}
          projects={projects}
          disabled={busy}
          error={error}
        />
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || name.trim() === ""}>
          {busy ? "Saving…" : "Save changes"}
        </Button>
      </DialogFooter>
    </form>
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
  const listResult = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const allProjects = useProjects();
  const projects = selectClientProjects(allProjects, environmentId);
  const runCreate = useAtomCommand(createEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<FideEnvironmentApiKey | null>(null);
  const [name, setName] = useState("");
  const [scopeMode, setScopeMode] = useState<"environment" | "projects">("projects");
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [accessLevel, setAccessLevel] = useState<AuthMcpClientAccess>("auto");
  const [threadVisibility, setThreadVisibility] =
    useState<FideClientThreadVisibility>("own-threads");
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{
    readonly name: string;
    readonly secret: string;
  } | null>(null);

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
  const sessionsById = new Map<string, ExternalAccessSession>(
    sessions.map((session) => [session.sessionId, session]),
  );
  const reload = () => registry.refresh(clientAccessList({ environmentId, input: {} }));

  function handleDialogOpenChange(open: boolean) {
    setDialogOpen(open);
    if (open) {
      setName("");
      setScopeMode("projects");
      setSelectedProjectIds(projects.length === 1 ? [projects[0]!.projectId] : []);
      setAccessLevel("auto");
      setThreadVisibility("own-threads");
      setDialogError(null);
      setRevealed(null);
    } else {
      setRevealed(null);
      setDialogError(null);
    }
  }

  function toggleProject(projectId: ProjectId, checked: boolean) {
    setSelectedProjectIds((current) =>
      checked
        ? current.includes(projectId)
          ? current
          : [...current, projectId]
        : current.filter((id) => id !== projectId),
    );
    setDialogError(null);
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === "") return;
    if (scopeMode === "projects" && selectedProjectIds.length === 0) {
      setDialogError("Select at least one project, or switch Projects to All projects.");
      return;
    }
    setBusy(true);
    setDialogError(null);
    const outcome = await runCreate({
      environmentId,
      input: {
        name: trimmed,
        scope:
          scopeMode === "environment"
            ? { kind: "environment" }
            : { kind: "projects", projectIds: [...selectedProjectIds] },
        threadVisibility,
        accessLevel,
      },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setDialogError(failureText(outcome));
      return;
    }
    setRevealed({ name: outcome.value.key.name, secret: outcome.value.secret });
    reload();
  }

  async function handleRevoke(key: FideEnvironmentApiKey) {
    const confirmed = await requestConfirmDialog(
      `Revoke "${key.name}"? Any apps or scripts using this key stop immediately and active runs it started are interrupted.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setRevokeError(null);
    const outcome = await runRevoke({ environmentId, input: { keyId: key.id } });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setRevokeError(failureText(outcome));
      return;
    }
    reload();
  }

  const headerControls = canWrite ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Dialog open={dialogOpen} onOpenChange={handleDialogOpenChange}>
        <DialogTrigger
          render={
            <Button size="xs" variant="outline">
              <KeyRoundIcon className="size-3" />
              Create API key
            </Button>
          }
        />
        <DialogPopup className="max-w-xl">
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
                <Button type="button" onClick={() => handleDialogOpenChange(false)}>
                  Done
                </Button>
              </DialogFooter>
            </>
          ) : (
            <form onSubmit={(event) => void handleCreate(event)}>
              <DialogHeader>
                <DialogTitle>Create Environment API key</DialogTitle>
                <DialogDescription>
                  Create a key for a script or app that connects to this environment.
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <EnvironmentApiKeyFormFields
                  name={name}
                  onNameChange={(value) => {
                    setName(value);
                    setDialogError(null);
                  }}
                  scopeMode={scopeMode}
                  onScopeModeChange={(value) => {
                    setScopeMode(value);
                    setDialogError(null);
                  }}
                  selectedProjectIds={selectedProjectIds}
                  onToggleProject={toggleProject}
                  accessLevel={accessLevel}
                  onAccessLevelChange={(value) => {
                    setAccessLevel(value);
                    setDialogError(null);
                  }}
                  threadVisibility={threadVisibility}
                  onThreadVisibilityChange={(value) => {
                    setThreadVisibility(value);
                    setDialogError(null);
                  }}
                  projects={projects}
                  disabled={busy}
                  error={dialogError}
                />
              </DialogPanel>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => handleDialogOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={busy || name.trim() === ""}>
                  {busy ? "Creating…" : "Create key"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogPopup>
      </Dialog>
      <Button size="xs" variant="default" onClick={() => openUseInAnotherApp(environmentId)}>
        <PlugIcon className="size-3" />
        Connect an app
      </Button>
    </div>
  ) : undefined;

  const hasEntries = oauthGrants.length > 0 || keys.length > 0;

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
                ? summarizeExternalAccess(keys.length, oauthGrants.length)
                : null
        }
        control={headerControls}
      >
        <ScrollArea scrollFade chainVerticalScroll className="max-h-[22.5rem]">
          <div className="flex flex-col gap-3 px-3 py-3.5 sm:px-4">
            {!canRead ? (
              <p className="text-xs text-muted-foreground">
                This connection can configure external access but cannot view existing OAuth apps or
                API keys.
              </p>
            ) : listError !== null ? (
              <p role="alert" className="text-xs text-destructive">
                {listError}
              </p>
            ) : !hasEntries ? (
              <p className="text-xs text-muted-foreground">
                No external apps or API keys yet. Connect an app to get started, or create an API
                key for a script.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
                {oauthGrants.map((grant) => {
                  const session = sessionsById.get(grant.sessionId);
                  const label = session?.label ?? grant.sessionId;
                  const revoking = session !== undefined && revokingSessionId === session.sessionId;
                  return (
                    <li
                      key={`oauth:${grant.sessionId}`}
                      className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
                      <Badge variant="outline" size="sm">
                        {grant.protocol === "a2a" ? "A2A" : "MCP"}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {describeProjectIds(grant.projectIds, projectTitles)}
                      </Badge>
                      {session !== undefined ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={!canWrite || busy || revoking}
                          onClick={() => onRevokeSession(session.sessionId)}
                        >
                          {revoking ? "Revoking…" : "Revoke"}
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
                {keys.map((key) => (
                  <li
                    key={`key:${key.id}`}
                    className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium">{key.name}</span>
                    <Badge variant="secondary" size="sm">
                      API key
                    </Badge>
                    <Badge variant="outline" size="sm">
                      {describeKeyScope(key, projectTitles)}
                    </Badge>
                    <Badge variant="outline" size="sm">
                      {ACCESS_LABELS[key.accessLevel]}
                    </Badge>
                    <Badge variant="outline" size="sm">
                      {VISIBILITY_LABELS[key.threadVisibility]}
                    </Badge>
                    <code className="hidden text-xs text-muted-foreground sm:inline">
                      {key.prefix}…
                    </code>
                    {canWrite ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setEditingKey(key)}
                      >
                        Edit
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!canWrite || busy}
                      onClick={() => void handleRevoke(key)}
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            {revokeError !== null ? (
              <p role="alert" className="text-xs text-destructive">
                {revokeError}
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
    </>
  );
}

/**
 * Settings → Projects (project scope): one-row shortcut to open the Connect an app dialog
 * preselected to this project's environment and projectId.
 */
export function FideProjectExternalAccessSection() {
  const { scope, connectedEnvironments } = useSettingsScope();
  if (scope.kind !== "project" && scope.kind !== "checkout") return null;

  const byId = new Map(connectedEnvironments.map((env) => [env.environmentId, env]));
  const targets = scope.members.flatMap((member) => {
    const environment = byId.get(member.environmentId);
    return environment
      ? [{ key: `${member.environmentId}:${member.id}`, environment, projectId: member.id }]
      : [];
  });

  if (targets.length === 0) return null;
  const multiple = targets.length > 1;

  return (
    <SettingsSection title="External access">
      {targets.map((target) => {
        const isFideServer =
          target.environment.serverConfig?.environment.capabilities.fideServer === true;
        return (
          <SettingsRow
            key={target.key}
            title={multiple ? `Connect an app (${target.environment.label})` : "Connect an app"}
            description={
              isFideServer
                ? "Configure A2A, the Client SDK, or MCP access for this project."
                : "Connect AI tools to this environment via MCP."
            }
            control={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  openUseInAnotherApp(target.environment.environmentId, target.projectId)
                }
              >
                <PlugIcon className="size-3.5" />
                Configure…
              </Button>
            }
          />
        );
      })}
    </SettingsSection>
  );
}
