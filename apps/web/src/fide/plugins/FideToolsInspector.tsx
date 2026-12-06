import type {
  EnvironmentId,
  FidePluginInspectFileEntry,
  FidePluginsInspectMcpServerResult,
  ProjectId,
} from "@t3tools/contracts";
import { FileIcon, FolderIcon, PencilIcon, BotIcon, Trash2Icon } from "lucide-react";
import { useId, useRef, useState } from "react";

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
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";

import { buildEditSkillPrompt, buildFixMcpServerPrompt } from "./askAgentPrompts";
import { FideCodePane, FideCodeViewerDialog, type CodeViewerState } from "./FideCodeViewerDialog";
import { McpToolDetails } from "./McpToolDetails";
import { formatByteSize } from "./mcpToolSchema";
import {
  createSkillCommand,
  deleteSkillCommand,
  failureMessage,
  inspectMcpServerCommand,
  pluginCommandOptions,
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

interface SkillTarget {
  readonly environmentId: EnvironmentId;
  /** The project in view, where an agent asked to edit the skill works; null for no project. */
  readonly projectId: ProjectId | null;
  readonly name: string;
  /** A path the environment reported for the skill: its `SKILL.md` or its folder. */
  readonly skillPath: string;
  /** Whether this client may write files on the environment; the server still checks the skill. */
  readonly canWriteFiles: boolean;
}

/**
 * Settings → Tools (Skills tab): `open` reads a discovered skill's `SKILL.md`; render `dialog` to
 * show it with the files beside it. A skill the user owns can be edited or deleted there;
 * `onChanged` runs after either so the caller can rescan.
 */
export function useFideSkillInspector({
  onChanged,
}: { readonly onChanged?: (environmentId: EnvironmentId) => void } = {}) {
  const { state, read, reset } = useReadPluginFile();
  const [target, setTarget] = useState<SkillTarget | null>(null);
  const [folder, setFolder] = useState<SkillFolder>(EMPTY_FOLDER);
  const [selectedPath, setSelectedPath] = useState<string | undefined>(undefined);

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
    if (selectedPath === undefined) setSelectedPath(loaded.path);
  }

  const open = (next: SkillTarget) => {
    setTarget(next);
    setFolder(EMPTY_FOLDER);
    setSelectedPath(undefined);
    read(next.environmentId, { kind: "skill", skillPath: next.skillPath });
  };

  const close = () => {
    setTarget(null);
    reset();
  };

  const readFile = (skill: SkillTarget, path: string) =>
    read(skill.environmentId, { kind: "skill", skillPath: skill.skillPath, relativePath: path });

  const dialog =
    target === null ? null : (
      <SkillInspectorDialog
        key={`${target.environmentId}:${target.skillPath}`}
        target={target}
        state={state}
        folder={folder}
        selectedPath={selectedPath}
        onSelectPath={(path) => {
          setSelectedPath(path);
          readFile(target, path);
        }}
        onSaved={(path) => {
          readFile(target, path);
          onChanged?.(target.environmentId);
        }}
        onDeleted={() => {
          close();
          onChanged?.(target.environmentId);
        }}
        onClose={close}
      />
    );

  return { open, dialog };
}

function SkillInspectorDialog({
  target,
  state,
  folder,
  selectedPath,
  onSelectPath,
  onSaved,
  onDeleted,
  onClose,
}: {
  readonly target: SkillTarget;
  readonly state: CodeViewerState;
  readonly folder: SkillFolder;
  readonly selectedPath: string | undefined;
  readonly onSelectPath: (path: string) => void;
  readonly onSaved: (path: string) => void;
  readonly onDeleted: () => void;
  readonly onClose: () => void;
}) {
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

  const file = state.kind === "loaded" ? state.file : undefined;
  const canWriteSkill = folder.writable === true && target.canWriteFiles;
  const canEdit = file?.writable === true && target.canWriteFiles;

  const save = () => {
    if (editing === null) return;
    setSaving(true);
    setSaveError(null);
    void runWrite({
      environmentId: target.environmentId,
      input: { skillPath: target.skillPath, relativePath: editing.path, content: editing.draft },
    }).then((outcome) => {
      setSaving(false);
      if (outcome._tag === "Failure") {
        setSaveError(failureMessage(outcome));
        return;
      }
      setEditing(null);
      onSaved(editing.path);
    });
  };

  const deleteSkill = () => {
    setDeleting(true);
    setDeleteError(null);
    void runDelete({
      environmentId: target.environmentId,
      input: { skillPath: target.skillPath },
    }).then((outcome) => {
      setDeleting(false);
      if (outcome._tag === "Failure") {
        setDeleteError(failureMessage(outcome));
        return;
      }
      setConfirmingDelete(false);
      onDeleted();
    });
  };

  const editWithAgent = canWriteSkill ? (
    <Button
      size="xs"
      variant="ghost"
      disabled={askAgent.opening || !askAgent.canOpen(target.environmentId, target.projectId)}
      onClick={() =>
        void askAgent
          .openDraft({
            environmentId: target.environmentId,
            projectId: target.projectId,
            prompt: buildEditSkillPrompt({ name: target.name, skillPath: target.skillPath }),
          })
          .then((opened) => {
            if (opened) onClose();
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
    <span className="text-xs text-muted-foreground">Read-only</span>
  ) : null;

  return (
    <>
      <FideCodeViewerDialog
        open
        onOpenChange={(isOpen) => {
          if (!isOpen) onClose();
        }}
        title={target.name}
        subtitle={target.skillPath}
        state={state}
        files={folder.files}
        selectedPath={selectedPath}
        onSelectPath={onSelectPath}
        headerActions={headerActions}
        titleActions={titleActions}
      >
        {editing !== null ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-all font-mono text-xs text-muted-foreground">
                {editing.path}
              </span>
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
        ) : undefined}
      </FideCodeViewerDialog>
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
    </>
  );
}

function SkillFolderContents({ folder }: { readonly folder: SkillFolder }) {
  const entries = summarizeSkillFolder(folder.files);
  return (
    <div className="flex min-h-0 flex-col gap-2 px-6 text-sm">
      {folder.root !== undefined ? (
        <p className="break-all font-mono text-xs text-muted-foreground">{folder.root}</p>
      ) : null}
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
export function FideCreateSkillDialog({
  open,
  onOpenChange,
  environmentId,
  scope,
  cwd,
  scopeLabel,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly scope: "personal" | "project";
  readonly cwd: string | null;
  readonly scopeLabel: string;
  readonly onCreated: (skillPath: string) => void;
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
      onOpenChange(false);
      onCreated(outcome.value.path);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>New skill</DialogTitle>
          <DialogDescription>
            Saved for {scopeLabel}. Agents pick it up in their next session.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-4"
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
                  name !== "" && !nameValid
                    ? "text-destructive-foreground"
                    : "text-muted-foreground",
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
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={creating} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!nameValid || creating} onClick={create}>
            {creating ? <Spinner className="size-3.5" /> : null}
            Create skill
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface McpServerTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly serverName: string;
  /** The command or URL, as the settings row shows it. */
  readonly transportSummary: string;
}

type InspectState =
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly result: FidePluginsInspectMcpServerResult }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Settings → Tools (MCP servers tab): `open` connects to one standalone MCP server to list its
 * tools and find the local scripts its command runs; render `dialog` to show them.
 */
export function useFideMcpServerInspector() {
  const runInspect = useAtomCommand(inspectMcpServerCommand, pluginCommandOptions);
  const [target, setTarget] = useState<McpServerTarget | null>(null);
  const [inspect, setInspect] = useState<InspectState>({ kind: "loading" });
  const latest = useRef(0);

  const probe = (server: McpServerTarget) => {
    latest.current += 1;
    const request = latest.current;
    setInspect({ kind: "loading" });
    void runInspect({
      environmentId: server.environmentId,
      input: {
        name: server.serverName,
        ...(server.projectId === null ? {} : { projectId: server.projectId }),
      },
    }).then((outcome) => {
      if (request !== latest.current) return;
      if (outcome._tag === "Failure") {
        setInspect({
          kind: "failed",
          message: isUnsupportedPluginRpc(outcome.cause)
            ? UNSUPPORTED_INSPECT_TEXT
            : failureMessage(outcome),
        });
        return;
      }
      setInspect({ kind: "loaded", result: outcome.value });
    });
  };

  const open = (next: McpServerTarget) => {
    setTarget(next);
    probe(next);
  };

  const dialog =
    target === null ? null : (
      <McpServerInspectorDialog
        key={`${target.environmentId}:${target.projectId ?? ""}:${target.serverName}`}
        target={target}
        inspect={inspect}
        onRefresh={() => probe(target)}
        onClose={() => {
          latest.current += 1;
          setTarget(null);
        }}
      />
    );

  return { open, dialog };
}

function McpServerInspectorDialog({
  target,
  inspect,
  onRefresh,
  onClose,
}: {
  readonly target: McpServerTarget;
  readonly inspect: InspectState;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId, serverName } = target;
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
  const problem =
    inspect.kind === "failed"
      ? inspect.message
      : inspect.kind === "loaded" && inspect.result.problem !== undefined
        ? `Could not list tools: ${inspect.result.problem}`
        : undefined;

  return (
    <FideCodeViewerDialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
      title={serverName}
      subtitle={target.transportSummary}
      state={code.state}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            aria-label="Inspect"
            variant="segmented"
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
          <Button size="xs" variant="outline" disabled={loading} onClick={onRefresh}>
            <RefreshIcon refreshing={loading} />
            Refresh
          </Button>
        </div>

        {problem !== undefined ? (
          <div className="flex flex-wrap items-start gap-2">
            <p
              role="alert"
              className="min-w-0 flex-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
            >
              {problem}
            </p>
            <Button
              size="xs"
              variant="outline"
              disabled={askAgent.opening || !askAgent.canOpen(environmentId, projectId)}
              onClick={() =>
                void askAgent
                  .openDraft({
                    environmentId,
                    projectId,
                    prompt: buildFixMcpServerPrompt({
                      kind: "standalone",
                      name: serverName,
                      transportSummary: target.transportSummary,
                      problem,
                    }),
                  })
                  .then((opened) => {
                    if (opened) onClose();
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
          <div className="min-h-0 flex-1 overflow-auto">
            {inspect.result.tools.length > 0 ? (
              <McpToolDetails tools={inspect.result.tools} onCallTool={callTool} />
            ) : inspect.result.problem === undefined ? (
              <p className="py-6 text-sm text-muted-foreground">Connected, no tools reported.</p>
            ) : null}
          </div>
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
      </div>
    </FideCodeViewerDialog>
  );
}
