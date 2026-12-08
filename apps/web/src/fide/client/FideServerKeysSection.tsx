import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthMcpClientAccess,
  type EnvironmentId,
  type FideClientKey,
  type FideClientThreadVisibility,
  type FideOAuthGrantSummary,
  type ProjectId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { type FormEvent, useContext, useState } from "react";

import { SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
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
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  clientAccessCommandOptions,
  clientAccessList,
  createClientKeyCommand,
  revokeClientKeyCommand,
} from "./clientCommands";
import { selectClientProjects } from "./clientSettings.logic";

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
  key: FideClientKey,
  projectTitles: ReadonlyMap<ProjectId, string>,
): string {
  return key.scope.kind === "environment"
    ? "All projects"
    : describeProjectIds(key.scope.projectIds, projectTitles);
}

export function FideServerKeysSection({
  environmentId,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
}) {
  const isFideServer = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.fideServer === true,
  );
  if (!isFideServer) return null;
  return <FideServerKeysContent environmentId={environmentId} canWrite={canWrite} />;
}

function FideServerKeysContent({
  environmentId,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
}) {
  const registry = useContext(RegistryContext);
  const listResult = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const allProjects = useProjects();
  const projects = selectClientProjects(allProjects, environmentId);
  const runCreate = useAtomCommand(createClientKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeClientKeyCommand, clientAccessCommandOptions);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const [name, setName] = useState("");
  const [scopeMode, setScopeMode] = useState<"environment" | "projects">("projects");
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [accessLevel, setAccessLevel] = useState<AuthMcpClientAccess>("auto");
  const [threadVisibility, setThreadVisibility] =
    useState<FideClientThreadVisibility>("own-threads");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{
    readonly name: string;
    readonly secret: string;
  } | null>(null);

  if (AsyncResult.isFailure(listResult)) return null;
  const keys: ReadonlyArray<FideClientKey> = AsyncResult.isSuccess(listResult)
    ? listResult.value.keys
    : [];
  const oauthGrants: ReadonlyArray<FideOAuthGrantSummary> = AsyncResult.isSuccess(listResult)
    ? (listResult.value.oauthGrants ?? [])
    : [];
  const projectTitles = new Map<ProjectId, string>(projects.map((p) => [p.projectId, p.title]));
  const reload = () => registry.refresh(clientAccessList({ environmentId, input: {} }));

  function toggleProject(projectId: ProjectId, checked: boolean) {
    setSelectedProjectIds((current) =>
      checked
        ? current.includes(projectId)
          ? current
          : [...current, projectId]
        : current.filter((id) => id !== projectId),
    );
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === "") return;
    if (scopeMode === "projects" && selectedProjectIds.length === 0) {
      setError("Select at least one project, or switch scope to All projects.");
      return;
    }
    setBusy(true);
    setError(null);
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
      setError(String(outcome.cause));
      return;
    }
    setName("");
    setRevealed({ name: outcome.value.key.name, secret: outcome.value.secret });
    reload();
  }

  async function handleRevoke(key: FideClientKey) {
    const confirmed = await requestConfirmDialog(
      `Revoke "${key.name}"? Any MCP, A2A, or Client API connections using this key stop immediately and active runs it started are interrupted.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setError(null);
    const outcome = await runRevoke({ environmentId, input: { keyId: key.id } });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(String(outcome.cause));
      return;
    }
    reload();
  }

  return (
    <SettingsSection
      title="Server API keys"
      description="Static credentials for MCP (/mcp), A2A, and the Client API. Each key has a project scope, permission level, and thread visibility."
    >
      <div className="flex flex-col gap-3 px-3 py-3.5 sm:px-4">
        {revealed !== null ? (
          <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs font-medium text-foreground">
                  Copy your new key "{revealed.name}"
                </p>
                <p className="text-xs text-muted-foreground">
                  Shown once. Store it on your server (never in browser code).
                </p>
              </div>
              <Button type="button" size="xs" variant="ghost" onClick={() => setRevealed(null)}>
                Dismiss
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-md bg-background/80 px-2.5 py-1.5 font-mono text-xs text-foreground">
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
          </div>
        ) : null}

        {keys.length === 0 ? (
          <span className="text-xs text-muted-foreground">No Server API keys yet.</span>
        ) : (
          <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
            {keys.map((key) => (
              <li key={key.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">{key.name}</span>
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

        {canWrite ? (
          <form
            className="flex flex-col gap-3 rounded-md border border-border/60 bg-muted/20 p-3"
            onSubmit={(event) => void handleCreate(event)}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
                aria-label="Key name"
                placeholder="Key name (e.g. Production backend)"
                maxLength={100}
                required
                disabled={busy}
                className="min-w-44 flex-1"
              />
              <Select
                value={scopeMode}
                onValueChange={(value) => {
                  setScopeMode(value as "environment" | "projects");
                  setError(null);
                }}
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label="Key scope" className="min-w-36">
                  <SelectValue>
                    {scopeMode === "environment" ? "All projects" : "Selected projects"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="projects">Selected projects</SelectItem>
                  <SelectItem value="environment">All projects</SelectItem>
                </SelectPopup>
              </Select>
              <Select
                value={accessLevel}
                onValueChange={(value) => setAccessLevel(value as AuthMcpClientAccess)}
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label="Permission level" className="min-w-32">
                  <SelectValue>{ACCESS_LABELS[accessLevel]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {AuthMcpClientAccess.literals.map((level) => (
                    <SelectItem key={level} value={level}>
                      {ACCESS_LABELS[level]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Select
                value={threadVisibility}
                onValueChange={(value) => setThreadVisibility(value as FideClientThreadVisibility)}
                disabled={busy}
              >
                <SelectTrigger size="sm" aria-label="Thread visibility" className="min-w-32">
                  <SelectValue>{VISIBILITY_LABELS[threadVisibility]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="own-threads">Own threads</SelectItem>
                  <SelectItem value="all-threads">All threads</SelectItem>
                </SelectPopup>
              </Select>
              <Button type="submit" size="sm" variant="outline" disabled={busy}>
                Create key
              </Button>
            </div>

            {scopeMode === "projects" ? (
              <div className="flex flex-wrap gap-3">
                {projects.length === 0 ? (
                  <span className="text-xs text-muted-foreground">
                    No projects on this environment yet.
                  </span>
                ) : (
                  projects.map((project) => (
                    <label
                      key={project.projectId}
                      className="flex items-center gap-1.5 text-xs text-foreground"
                    >
                      <Checkbox
                        checked={selectedProjectIds.includes(project.projectId)}
                        onCheckedChange={(checked) =>
                          toggleProject(project.projectId, checked === true)
                        }
                        disabled={busy}
                      />
                      <span>{project.title}</span>
                    </label>
                  ))
                )}
              </div>
            ) : null}
          </form>
        ) : null}

        {oauthGrants.length > 0 ? (
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              OAuth grant scopes (revoke in Connected apps above)
            </span>
            <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
              {oauthGrants.map((grant) => (
                <li
                  key={grant.sessionId}
                  className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs"
                >
                  <code className="min-w-0 flex-1 truncate text-muted-foreground">
                    {grant.sessionId}
                  </code>
                  <Badge variant="outline" size="sm">
                    {grant.protocol === "a2a" ? "A2A" : "MCP"}
                  </Badge>
                  <Badge variant="outline" size="sm">
                    {describeProjectIds(grant.projectIds, projectTitles)}
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {error !== null ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}
