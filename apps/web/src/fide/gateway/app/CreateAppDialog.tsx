import { useState } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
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
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useProjects } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { FideWorkspace } from "../../workspaceApi";
import { formatGatewayErrorSummary } from "../gatewayApps.logic";
import { gatewayClient as client } from "../gatewayClient";
import { useGatewayAtoms, useGatewayQuery } from "../gatewayQueries";
import type { GatewayMcpConnection, GatewayResourceDirectory } from "../gatewaySchemas";
import { connectionServerName, inspectAssignment } from "../manageProjects.logic";
import { useServerStatus } from "../useEnvironmentAssignment";
import { AgentAccess } from "./AgentAccess";
import { findFideAppServer } from "./fideAppServer";
import { newAppPrompt } from "./newAppPrompt";
import { ProjectField } from "./ProjectField";
import { CopyButton } from "./tools/code";

type Props = { workspace: FideWorkspace; close: () => void; refresh: () => void };

export function CreateAppDialog({
  initialDescription = "",
  ...props
}: Props & { initialDescription?: string }) {
  const [paste, setPaste] = useState(false);
  const [description, setDescription] = useState(initialDescription);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
    >
      <DialogPopup className="max-w-2xl">
        {paste ? (
          <FromSource {...props} back={() => setPaste(false)} />
        ) : (
          <WithAgent
            {...props}
            description={description}
            setDescription={setDescription}
            pasteSource={() => setPaste(true)}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

/** Connected projects, starting with the one Settings is showing, else the last one used. */
function useAgentProjects() {
  const { scope } = useSettingsScope();
  const { environments } = useEnvironments();
  const { defaultProjectRef } = useHandleNewThread();
  const items = useProjects().flatMap((project) => {
    const environment = environments.find((item) => item.environmentId === project.environmentId);
    if (project.archivedAt != null || environment?.connection.phase !== "connected") return [];
    const label = settingsScopeEnvironmentLabel(environment, environments);
    return [
      {
        id: JSON.stringify([project.environmentId, project.id]),
        name: `${project.title} · ${label}`,
        project,
        label,
        config: environment.serverConfig,
      },
    ];
  });
  const scoped = scope.kind === "project" || scope.kind === "checkout" ? scope.members : [];
  const initial =
    items.find(({ project }) =>
      scoped.some((m) => m.environmentId === project.environmentId && m.id === project.id),
    ) ??
    items.find(
      ({ project }) =>
        project.environmentId === defaultProjectRef?.environmentId &&
        project.id === defaultProjectRef.projectId,
    ) ??
    items[0];
  return { items, initial };
}

/** True only when access is known to be missing, so a failed check never blocks the thread. */
function useAccessMissing(
  workspace: FideWorkspace,
  target: ReturnType<typeof useAgentProjects>["initial"],
  url: string | null,
  directory: {
    connections: readonly GatewayMcpConnection[];
    resources: GatewayResourceDirectory;
  } | null,
) {
  const settings = target?.config?.settings;
  const projectId = target?.project.id;
  const fullName = connectionServerName(workspace.publicId, null);
  const full = settings && url ? inspectAssignment(settings, fullName, url) : null;
  const fullOn = full === "all" || (Array.isArray(full) && full.includes(projectId));
  const covering =
    settings && url && projectId && directory && !fullOn
      ? findFideAppServer({
          workspacePublicId: workspace.publicId,
          url,
          settings,
          projectId,
          connections: directory.connections,
          apps: directory.resources.apps.map((entry) => entry.app),
        })
      : null;
  const { signIn } = useServerStatus(
    covering?.name ?? fullName,
    target?.project.environmentId,
    covering?.assigned ?? (fullOn && full ? full : undefined),
    settings?.mcpGatewayEnabled === true,
  );
  if (!settings || !url || !directory) return false;
  if (!fullOn && !covering) return full !== null;
  return !settings.mcpGatewayEnabled || signIn === "signed-out";
}

function WithAgent({
  workspace,
  close,
  description,
  setDescription,
  pasteSource,
}: Props & {
  description: string;
  setDescription: (value: string) => void;
  pasteSource: () => void;
}) {
  const { items, initial } = useAgentProjects();
  const { handleNewThread } = useHandleNewThread();
  const [choice, setChoice] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const target = items.find((item) => item.id === choice) ?? initial;
  const clients = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayConnectedClientsAtom(workspace.publicId),
  );
  const endpoint = clients.data ? clients.data.gatewayOrigin + "/mcp" : null;
  const prompt = newAppPrompt({ description, workspace: workspace.name, endpoint });
  const directory = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayConnectionsAtom(workspace.publicId),
  );
  const [changingAccess, setChangingAccess] = useState(false);
  const accessMissing = useAccessMissing(workspace, target, endpoint, directory.data);

  const start = async () => {
    if (!target) return;
    setOpening(true);
    const ref = scopeProjectRef(target.project.environmentId, target.project.id);
    const draft = await handleNewThread(ref, { prompt }).catch(() => null);
    setOpening(false);
    if (!draft) {
      toastManager.add({ type: "error", title: "Couldn’t open a new thread" });
      return;
    }
    // A project keeps one draft, and text already in it is never replaced.
    if (useComposerDraftStore.getState().getComposerDraft(draft.draftId)?.prompt !== prompt)
      toastManager.add({
        type: "warning",
        title: "This project already has an unsent draft",
        description: "Send or clear it, then create the app again.",
      });
    close();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Create app</DialogTitle>
        <DialogDescription>
          Describe what it should do. Your agent writes the app, deploys it to {workspace.name} and
          helps you connect the accounts it needs.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-1.5">
          <Label htmlFor="new-app-description">What should it do?</Label>
          <Textarea
            id="new-app-description"
            rows={4}
            placeholder="Every Monday, summarize my open Linear issues and post them to #eng in Slack."
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
        {target ? (
          <ProjectField
            items={items}
            current={target}
            disabled={opening || changingAccess}
            onSelect={setChoice}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            No connected project. Copy the prompt to use it with another agent.
          </p>
        )}
        {target &&
          (clients.data && directory.data && target.config ? (
            <AgentAccess
              key={target.id}
              workspace={workspace}
              gatewayOrigin={clients.data.gatewayOrigin}
              clients={clients.data.clients}
              clientsRefreshing={clients.refreshing}
              connections={directory.data.connections}
              apps={directory.data.resources.apps.map((entry) => entry.app)}
              environmentId={target.project.environmentId}
              environmentLabel={target.label}
              config={target.config}
              projectId={target.project.id}
              projectName={target.project.title}
              onBusyChange={setChangingAccess}
            />
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {clients.error || directory.error
                ? "Couldn’t check whether agents in this project can create apps."
                : "Checking whether agents in this project can create apps…"}
            </p>
          ))}
      </DialogPanel>
      <DialogFooter>
        <Button
          size="sm"
          variant="ghost"
          className="sm:me-auto"
          disabled={changingAccess}
          onClick={pasteSource}
        >
          Paste source instead
        </Button>
        <CopyButton code={prompt} label="Copy prompt" text="Copy prompt" />
        <Button
          size="sm"
          disabled={!target || opening || changingAccess || accessMissing}
          onClick={() => void start()}
        >
          {opening ? "Opening…" : "Open in new thread"}
        </Button>
      </DialogFooter>
    </>
  );
}

function FromSource({ workspace, close, refresh, back }: Props & { back: () => void }) {
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setCreating(true);
    setError(null);
    const release = await client.frameworkRelease(workspace.publicId);
    const created = release.ok
      ? await client.createApp(workspace.publicId, name.trim(), [
          { path: "index.ts", content: source },
          {
            path: "package.json",
            content: JSON.stringify({ dependencies: { apps: release.data.version } }, null, 2),
          },
        ])
      : release;
    setCreating(false);
    if (!created.ok) {
      setError(formatGatewayErrorSummary(created.error));
      return;
    }
    toastManager.add({
      type: "success",
      title: `Created ${created.data.name}. Open Source to deploy it.`,
    });
    close();
    refresh();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Create app from source</DialogTitle>
        <DialogDescription>
          Paste your index.ts source. Fide adds a package.json with the current apps version. You
          can add files before deploying.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-3">
          <Input
            aria-label="App name"
            placeholder="App name"
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Textarea
            aria-label="index.ts"
            rows={12}
            spellCheck={false}
            value={source}
            onChange={(event) => setSource(event.target.value)}
          />
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button size="sm" variant="ghost" className="sm:me-auto" disabled={creating} onClick={back}>
          Create with an agent instead
        </Button>
        <Button
          size="sm"
          disabled={creating || !name.trim() || !source.trim()}
          onClick={() => void create()}
        >
          {creating ? "Creating…" : "Create app"}
        </Button>
      </DialogFooter>
    </>
  );
}
