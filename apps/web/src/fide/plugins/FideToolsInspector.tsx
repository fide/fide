import type {
  EnvironmentId,
  FidePluginInspectFileEntry,
  FidePluginsInspectMcpServerResult,
  FidePluginsReadFileResult,
  ProjectId,
} from "@t3tools/contracts";
import { BotIcon, FileIcon, FolderIcon, InfoIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useContext, useId, useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";

import { FideCopyablePath, joinFullPath } from "../FideCopyablePath";
import { buildEditSkillPrompt, buildFixMcpServerPrompt } from "./askAgentPrompts";
import { FideCodePane, type CodeViewerState } from "./FideCodeViewerDialog";
import {
  FideToolsDetailFooter,
  FideToolsDetailPage,
  type ToolsDetailEnvironment,
} from "./FideToolsDetailPage";
import { McpToolDetails } from "./McpToolDetails";
import { formatByteSize } from "./mcpToolSchema";
import {
  createSkillCommand,
  deleteSkillCommand,
  failureMessage,
  mcpServerInspection,
  pluginCommandOptions,
  pluginFile,
  writeSkillFileCommand,
} from "./pluginCommands";
import { isUnsupportedPluginRpc } from "./pluginScope";
import { summarizeSkillFolder } from "./skillFiles.logic";
import { useAskAgent } from "./useAskAgent";
import { useCallTool } from "./usePluginTools";
import { UNSUPPORTED_INSPECT_TEXT, useReadPluginFile } from "./useReadPluginFile";

/** What the last read reported about the skill's folder, kept while another file loads. */
interface SkillFolder {
  readonly root: string | undefined;
  readonly files: readonly FidePluginInspectFileEntry[];
  readonly filesUnlisted: boolean;
  readonly writable: boolean | undefined;
}

const EMPTY_FOLDER: SkillFolder = {
  root: undefined,
  files: [],
  filesUnlisted: false,
  writable: undefined,
};

export interface SkillTarget {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  /** The project in view, where an agent asked to edit the skill works; null for no project. */
  readonly projectId: ProjectId | null;
  readonly name: string;
  /** A path the environment reported for the skill: its `SKILL.md` or its folder. */
  readonly skillPath: string;
  /** Whether this client may write files on the environment; the server still checks the skill. */
  readonly canWriteFiles: boolean;
}

function readOnlySkillReason(skillPath: string): string {
  const segments = skillPath.replaceAll("\\", "/").split("/");
  if (segments.includes(".system")) {
    return "Built-in agent skill. The agent manages this folder and may overwrite edits on update. Create a personal or project skill with the same name to customize it.";
  }
  if (segments.includes("node_modules") || segments.includes("plugins")) {
    return "Managed by a plugin or package, so edits here could be overwritten on update. Create a personal or project skill to customize it.";
  }
  return "Lives outside your editable skill folders (such as ~/.agents/skills or this project's skills folder). Create a personal or project skill to manage it here.";
}

/**
 * Settings → Tools (Skills tab): one discovered skill's `SKILL.md` with the files beside it. A
 * skill the user owns can be edited or deleted here; `onChanged` runs after an edit so the caller
 * can rescan, and `onDeleted` after a delete.
 */
export function FideSkillInspectorPage({
  target,
  onChanged,
  onDeleted,
}: {
  readonly target: SkillTarget;
  readonly onChanged: () => void;
  readonly onDeleted: () => void;
}) {
  const registry = useContext(RegistryContext);
  const [folder, setFolder] = useState<SkillFolder>(EMPTY_FOLDER);
  // Unset until the user picks a file: the skill's own `SKILL.md` opens first.
  const [selectedPath, setSelectedPath] = useState<string | undefined>(undefined);
  const { environmentId, skillPath } = target;
  const fileAtom = pluginFile({
    environmentId,
    input: {
      kind: "skill",
      skillPath,
      ...(selectedPath === undefined ? {} : { relativePath: selectedPath }),
    },
  });
  const state = codeViewerStateOf(useAtomValue(fileAtom));
  const runWrite = useAtomCommand(writeSkillFileCommand, pluginCommandOptions);
  const runDelete = useAtomCommand(deleteSkillCommand, pluginCommandOptions);
  const [editing, setEditing] = useState<{ readonly path: string; readonly draft: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const askAgent = useAskAgent();

  // Each read returns the skill folder's listing; keep the last one while the next file loads.
  if (state.kind === "loaded") {
    const loaded = state.file;
    if (loaded.files !== undefined && loaded.files !== folder.files) {
      setFolder({
        root: loaded.root,
        files: loaded.files,
        filesUnlisted: loaded.filesUnlisted === true,
        writable: loaded.writable,
      });
    }
  }

  const file = state.kind === "loaded" ? state.file : undefined;
  const canWriteSkill = folder.writable === true && target.canWriteFiles;
  const canEdit = file?.writable === true && target.canWriteFiles;

  const save = () => {
    if (editing === null) return;
    setSaving(true);
    setSaveError(null);
    void runWrite({
      environmentId,
      input: { skillPath, relativePath: editing.path, content: editing.draft },
    }).then((outcome) => {
      setSaving(false);
      if (outcome._tag === "Failure") {
        setSaveError(failureMessage(outcome));
        return;
      }
      setEditing(null);
      registry.refresh(fileAtom);
      onChanged();
    });
  };

  const deleteSkill = () => {
    setDeleting(true);
    setDeleteError(null);
    void runDelete({ environmentId, input: { skillPath } }).then((outcome) => {
      setDeleting(false);
      if (outcome._tag === "Failure") {
        setDeleteError(failureMessage(outcome));
        return;
      }
      setConfirmingDelete(false);
      onDeleted();
    });
  };

  // Opening the draft navigates to its thread, which leaves this page.
  const editWithAgent = canWriteSkill ? (
    <Button
      size="xs"
      variant="ghost"
      disabled={askAgent.opening || !askAgent.canOpen(environmentId, target.projectId)}
      onClick={() =>
        void askAgent.openDraft({
          environmentId,
          projectId: target.projectId,
          prompt: buildEditSkillPrompt({ name: target.name, skillPath }),
        })
      }
    >
      <BotIcon className="size-3" />
      Edit with agent
    </Button>
  ) : null;

  const headerActions =
    file === undefined || !canEdit ? (
      editWithAgent
    ) : (
      <>
        {file.truncated ? (
          <span className="text-xs text-muted-foreground">Too large to edit here</span>
        ) : (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setSaveError(null);
              setEditing({ path: file.path, draft: file.content });
            }}
          >
            <PencilIcon className="size-3" />
            Edit
          </Button>
        )}
        {editWithAgent}
      </>
    );

  const titleActions = canWriteSkill ? (
    <Button
      size="xs"
      variant="ghost-destructive"
      onClick={() => {
        setDeleteError(null);
        setConfirmingDelete(true);
      }}
    >
      <Trash2Icon className="size-3" />
      Delete skill
    </Button>
  ) : folder.writable === false ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className="inline-flex cursor-help items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <span>Read-only</span>
        <InfoIcon aria-hidden className="size-3 shrink-0" />
      </TooltipTrigger>
      <TooltipPopup side="bottom" align="end">
        <p className="max-w-64">{readOnlySkillReason(skillPath)}</p>
      </TooltipPopup>
    </Tooltip>
  ) : null;

  return (
    <FideToolsDetailPage
      title={target.name}
      environment={target.environment}
      subtitle={<FideCopyablePath path={skillPath} />}
      actions={titleActions}
    >
      {editing !== null ? (
        <div className="flex min-h-[min(40rem,calc(100dvh-16rem))] flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <FideCopyablePath path={joinFullPath(folder.root, editing.path)} />
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setEditing(null);
                setSaveError(null);
              }}
            >
              Cancel
            </Button>
            <Button size="xs" disabled={saving} onClick={save}>
              {saving ? <Spinner className="size-3" /> : null}
              Save
            </Button>
          </div>
          {saveError !== null ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive"
            >
              {saveError}
            </p>
          ) : null}
          <textarea
            aria-label={`Edit ${editing.path}`}
            className="min-h-40 flex-1 resize-none rounded-lg border border-border/60 bg-muted/40 px-3 py-2.5 font-mono text-2xs leading-5 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            spellCheck={false}
            disabled={saving}
            value={editing.draft}
            onChange={(event) => {
              const draft = event.target.value;
              setEditing((current) => (current === null ? null : { ...current, draft }));
            }}
          />
        </div>
      ) : (
        <FideCodePane
          state={state}
          files={folder.files}
          rootPath={folder.root}
          selectedPath={selectedPath ?? file?.path}
          onSelectPath={setSelectedPath}
          headerActions={headerActions}
        />
      )}
      <AlertDialog
        open={confirmingDelete}
        onOpenChange={(isOpen) => {
          if (!isOpen && !deleting) setConfirmingDelete(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete skill <code className="font-mono">{target.name}</code>?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Everything in this folder is deleted from this environment. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <SkillFolderContents folder={folder} />
          {deleteError !== null ? (
            <p role="alert" className="px-6 text-sm text-destructive">
              {deleteError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose disabled={deleting} render={<Button variant="outline" />}>
              Cancel
            </AlertDialogClose>
            <Button variant="destructive" disabled={deleting} onClick={deleteSkill}>
              {deleting ? <Spinner className="size-3.5" /> : null}
              Delete skill
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </FideToolsDetailPage>
  );
}

function SkillFolderContents({ folder }: { readonly folder: SkillFolder }) {
  const entries = summarizeSkillFolder(folder.files);
  return (
    <div className="flex min-h-0 flex-col gap-2 px-6 text-sm">
      {folder.root !== undefined ? <FideCopyablePath path={folder.root} /> : null}
      {entries.length > 0 ? (
        <ul
          aria-label="Contents to delete"
          className="max-h-48 overflow-auto rounded-lg border border-border/60 py-1"
        >
          {entries.map((entry) => (
            <li
              key={entry.kind === "file" ? entry.path : `${entry.name}/`}
              className="flex min-w-0 items-center gap-2 px-2.5 py-1 text-xs"
            >
              {entry.kind === "folder" ? (
                <FolderIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              ) : (
                <FileIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate font-mono">
                {entry.kind === "folder" ? `${entry.name}/` : entry.path}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground">
                {entry.kind === "folder"
                  ? `${entry.fileCount} ${entry.fileCount === 1 ? "file" : "files"} · ${formatByteSize(entry.size)}`
                  : formatByteSize(entry.size)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {folder.filesUnlisted ? (
        <p className="text-xs text-muted-foreground">
          The folder also holds files not shown here, such as hidden, generated or credential files.
          They are deleted too.
        </p>
      ) : null}
    </div>
  );
}

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Writes a new `SKILL.md` under the personal or project `.agents/skills` folder. */
export function FideCreateSkillPage({
  environmentId,
  environment,
  scope,
  cwd,
  scopeLabel,
  onCreated,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly scope: "personal" | "project";
  readonly cwd: string | null;
  readonly scopeLabel: string;
  readonly onCreated: (skillPath: string) => void;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const runCreate = useAtomCommand(createSkillCommand, pluginCommandOptions);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameValid = SKILL_NAME.test(name);
  const destination = `${scope === "personal" ? "~/" : ""}.agents/skills/${name || "<name>"}/SKILL.md`;

  const create = () => {
    if (!nameValid || creating) return;
    if (scope === "project" && cwd === null) {
      setError("This project has no workspace folder on this environment.");
      return;
    }
    setCreating(true);
    setError(null);
    void runCreate({
      environmentId,
      input: {
        scope,
        ...(scope === "project" && cwd !== null ? { cwd } : {}),
        name,
        description: description.trim(),
        instructions,
      },
    }).then((outcome) => {
      setCreating(false);
      if (outcome._tag === "Failure") {
        setError(
          isUnsupportedPluginRpc(outcome.cause)
            ? "This environment's server can't create skills. Update Fide there first."
            : failureMessage(outcome),
        );
        return;
      }
      onCreated(outcome.value.path);
    });
  };

  return (
    <FideToolsDetailPage
      title="New skill"
      environment={environment}
      subtitle={`Saved for ${scopeLabel}. Agents pick it up in their next session.`}
    >
      <form
        className="grid max-w-3xl gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-name`}>Skill name</Label>
          <Input
            id={`${id}-name`}
            font="mono"
            placeholder="review-pr"
            value={name}
            onChange={(event) => setName(event.target.value.toLowerCase())}
            aria-invalid={(name !== "" && !nameValid) || undefined}
            autoFocus
            spellCheck={false}
          />
          <p
            className={cn(
              "text-xs",
              name !== "" && !nameValid ? "text-destructive-foreground" : "text-muted-foreground",
            )}
          >
            {name !== "" && !nameValid ? (
              "Use up to 64 lowercase letters, digits, or hyphens, starting with a letter or digit."
            ) : (
              <>
                Creates <code className="font-mono">{destination}</code>
              </>
            )}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-description`}>Description</Label>
          <Input
            id={`${id}-description`}
            placeholder="Review a pull request for correctness and style."
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            One line saying when agents should use this skill.
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-instructions`}>Instructions</Label>
          <div className="font-mono">
            <Textarea
              id={`${id}-instructions`}
              size="sm"
              rows={8}
              placeholder={
                "Steps the agent follows when it uses this skill.\n\n1. Read the diff.\n2. Check tests cover the change.\n3. Summarize findings."
              }
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              spellCheck={false}
            />
          </div>
        </div>
        {error !== null ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {error}
          </p>
        ) : null}
        <FideToolsDetailFooter>
          <Button type="button" variant="outline" disabled={creating} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={!nameValid || creating}>
            {creating ? <Spinner className="size-3.5" /> : null}
            Create skill
          </Button>
        </FideToolsDetailFooter>
      </form>
    </FideToolsDetailPage>
  );
}

export interface McpServerTarget {
  readonly environmentId: EnvironmentId;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly projectId: ProjectId | null;
  readonly serverName: string;
  /** The command or URL, as the settings row shows it. */
  readonly transportSummary: string;
}

export type InspectState =
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly result: FidePluginsInspectMcpServerResult }
  | { readonly kind: "failed"; readonly message: string };

/** An inspection's state; a refresh keeps showing the last result until the new one lands. */
export function inspectStateOf(
  result: AsyncResult.AsyncResult<FidePluginsInspectMcpServerResult, unknown>,
): InspectState {
  if (AsyncResult.isSuccess(result)) return { kind: "loaded", result: result.value };
  if (AsyncResult.isFailure(result)) {
    return {
      kind: "failed",
      message: isUnsupportedPluginRpc(result.cause)
        ? UNSUPPORTED_INSPECT_TEXT
        : failureMessage({ cause: result.cause }),
    };
  }
  return { kind: "loading" };
}

/** Why an inspection shows no tools, if it failed or the server reported a problem. */
export function inspectProblem(inspect: InspectState): string | undefined {
  return inspect.kind === "failed"
    ? inspect.message
    : inspect.kind === "loaded" && inspect.result.problem !== undefined
      ? `Could not list tools: ${inspect.result.problem}`
      : undefined;
}

function codeViewerStateOf(
  result: AsyncResult.AsyncResult<FidePluginsReadFileResult, unknown>,
): CodeViewerState {
  if (AsyncResult.isSuccess(result)) return { kind: "loaded", file: result.value };
  if (AsyncResult.isFailure(result)) {
    return {
      kind: "failed",
      message: isUnsupportedPluginRpc(result.cause)
        ? UNSUPPORTED_INSPECT_TEXT
        : failureMessage({ cause: result.cause }),
    };
  }
  return { kind: "loading" };
}

/**
 * Settings → Tools (MCP servers tab): connects to one standalone MCP server to list its tools and
 * find the local scripts its command runs.
 */
export function FideMcpServerInspectorPage({
  target,
  icon,
  onEdit,
  onRemove,
}: {
  readonly target: McpServerTarget;
  readonly icon?: ReactNode;
  readonly onEdit?: () => void;
  readonly onRemove?: () => void;
}) {
  const { environmentId, projectId, serverName } = target;
  const registry = useContext(RegistryContext);
  const inspectionAtom = mcpServerInspection({
    environmentId,
    input: { name: serverName, ...(projectId === null ? {} : { projectId }) },
  });
  const inspection = useAtomValue(inspectionAtom);
  const inspect = inspectStateOf(inspection);
  const callTool = useCallTool(environmentId, { kind: "standalone", serverName, projectId });
  const askAgent = useAskAgent();
  const [tab, setTab] = useState<"tools" | "code">("tools");
  const code = useReadPluginFile();
  const [selectedPath, setSelectedPath] = useState<string | undefined>(undefined);
  const scriptFiles = inspect.kind === "loaded" ? inspect.result.scriptFiles : [];

  const openScript = (filePath: string) => {
    setSelectedPath(filePath);
    code.read(environmentId, {
      kind: "mcp-script",
      serverName,
      ...(projectId === null ? {} : { projectId }),
      filePath,
    });
  };

  const selectTab = (next: "tools" | "code") => {
    setTab(next);
    const first = scriptFiles[0];
    if (next === "code" && selectedPath === undefined && first !== undefined) {
      openScript(first.path);
    }
  };

  const loading = inspect.kind === "loading";
  const problem = inspectProblem(inspect);

  return (
    <FideToolsDetailPage
      icon={icon}
      title={serverName}
      environment={target.environment}
      subtitle={target.transportSummary}
      actions={
        <div className="flex items-center gap-1.5">
          {onEdit ? (
            <Button size="xs" variant="outline" onClick={onEdit}>
              Edit
            </Button>
          ) : null}
          {onRemove ? (
            <Button size="xs" variant="destructive-outline" onClick={onRemove}>
              Remove
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="outline"
                  aria-label="Refresh server"
                  disabled={inspection.waiting}
                  onClick={() => registry.refresh(inspectionAtom)}
                />
              }
            >
              <RefreshIcon refreshing={inspection.waiting} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">Refresh</TooltipPopup>
          </Tooltip>
        </div>
      }
    >
      <ToggleGroup
        aria-label="Inspect"
        variant="segmented"
        className="self-start"
        value={[tab]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "tools" || value === "code") selectTab(value);
        }}
      >
        <Toggle value="tools">
          {inspect.kind === "loaded" ? `Tools · ${inspect.result.tools.length}` : "Tools"}
        </Toggle>
        <Toggle value="code">
          {inspect.kind === "loaded" ? `Source code · ${scriptFiles.length}` : "Source code"}
        </Toggle>
      </ToggleGroup>

      {problem !== undefined ? (
        <div className="flex flex-wrap items-start gap-2">
          <p
            role="alert"
            className="min-w-0 flex-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
          >
            {problem}
          </p>
          {/* Opening the draft navigates to its thread, which leaves this page. */}
          <Button
            size="xs"
            variant="outline"
            disabled={askAgent.opening || !askAgent.canOpen(environmentId, projectId)}
            onClick={() =>
              void askAgent.openDraft({
                environmentId,
                projectId,
                prompt: buildFixMcpServerPrompt({
                  kind: "standalone",
                  name: serverName,
                  transportSummary: target.transportSummary,
                  problem,
                }),
              })
            }
          >
            <BotIcon className="size-3" />
            Fix with agent
          </Button>
        </div>
      ) : null}

      {loading ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          Connecting to server to list tools…
        </p>
      ) : inspect.kind !== "loaded" ? null : tab === "tools" ? (
        inspect.result.tools.length > 0 ? (
          <McpToolDetails tools={inspect.result.tools} onCallTool={callTool} />
        ) : inspect.result.problem === undefined ? (
          <p className="py-6 text-sm text-muted-foreground">Connected, no tools reported.</p>
        ) : null
      ) : scriptFiles.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">
          No local script files found in this server's command. Remote servers and installed
          packages have no source to show here.
        </p>
      ) : (
        <FideCodePane
          state={code.state}
          files={scriptFiles.map((file) => ({ path: file.path, label: file.label }))}
          selectedPath={selectedPath}
          onSelectPath={openScript}
        />
      )}
    </FideToolsDetailPage>
  );
}
