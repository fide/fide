import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { RefreshCwIcon, ScrollTextIcon } from "lucide-react";
import { AppRouteModalClose } from "~/components/AppRouteModal";
import { Dialog, DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { ToolDetailPopup } from "./ToolDetailDialog";
import { ToolPicker } from "./gateway/GatewayDialogHeading";
import { renderAppMarkdown } from "./gateway/app/appMarkdown";
import { ToolsLoading } from "./ToolsLoading";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import {
  Select,
  SelectTrigger,
  SelectPopup,
  SelectItem,
  SelectValue,
} from "~/components/ui/select";
import { useAtomValue } from "@effect/atom-react";
import type { AgentToolsSkill } from "@t3tools/contracts/agentTools";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EditorId } from "@t3tools/contracts/editor";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useProjects } from "~/state/entities";
import {
  groupSkillFiles,
  personalSkillTarget,
  type skillOrigin,
  projectSkillPath,
} from "./skillSettings";
import { useMessages } from "gt-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEffect, lazy, Suspense, useState, type ReactNode } from "react";
import { useProviderWorkspaceSnapshotRefresh } from "~/components/chat/useProviderWorkspaceSnapshotRefresh";
import { Button } from "~/components/ui/button";
import { useOpenInPreferredEditor } from "~/editorPreferences";
import {
  changeFileSaveSession,
  type FilePendingListener,
} from "~/components/files/fileSaveSessions";
import { useEnvironmentScope } from "~/state/session";
import { useProjectFileQuery, optimisticFileAtom } from "~/components/files/projectFilesQueryState";
import { cn } from "~/lib/utils";
import { useTheme } from "~/hooks/useTheme";
import { useClientSettings } from "~/hooks/useSettings";
import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";

const EditableFileSurface = lazy(() =>
  import("~/components/files/FilePreviewPanel").then((module) => ({
    default: module.EditableFileSurface,
  })),
);
const noop = () => {};
export function SkillDialog({
  choices,
  name,
  environmentName,
  onClose,
  actions,
  children,
}: {
  choices?: {
    skills: readonly AgentToolsSkill[];
    providers: readonly ServerProvider[];
    open: (name: string) => void;
  };
  name: string;
  /** Where the skill's files live and edits are saved. */
  environmentName?: ReactNode;
  onClose: () => void;
  actions?: ReactNode;
  /** The chosen view lives here so it survives switching skills. */
  children: (raw: boolean, setRaw: (raw: boolean) => void) => ReactNode;
}) {
  const [raw, setRaw] = useState(false);
  // One provider's icon would misrepresent a skill that several share, so those keep the skill icon.
  const item = (name: string, ids: AgentToolsSkill["providers"] = []) => ({
    id: name,
    name,
    provider:
      ids.length === 1
        ? choices?.providers.find(({ instanceId }) => instanceId === ids[0])
        : undefined,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <ToolDetailPopup>
        <div className="flex min-h-0 flex-1 flex-col bg-background text-sm">
          <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 ps-3 pe-2">
            <DialogTitle className="sr-only">{name}</DialogTitle>
            <DialogDescription className="sr-only">
              Skill preview and source for the selected environment and project scope.
            </DialogDescription>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {environmentName && (
                <>
                  <div className="min-w-0 ps-2">{environmentName}</div>
                  <span aria-hidden className="ps-2 text-muted-foreground">
                    /
                  </span>
                </>
              )}
              {choices ? (
                <ToolPicker
                  kind="skill"
                  current={item(
                    name,
                    choices.skills.find((skill) => skill.name === name)?.providers,
                  )}
                  items={choices.skills.map((skill) => item(skill.name, skill.providers))}
                  renderIcon={({ provider }) =>
                    provider ? (
                      <ProviderInstanceIcon
                        driverKind={provider.driver}
                        displayName={provider.displayName ?? provider.instanceId}
                        iconClassName="size-4"
                      />
                    ) : (
                      <ScrollTextIcon aria-hidden className="size-4 shrink-0" />
                    )
                  }
                  onSelect={(item) => choices.open(item.name)}
                />
              ) : (
                <span className="truncate ps-2">{name}</span>
              )}
            </div>
            {actions}
            <AppRouteModalClose />
          </header>
          {children(raw, setRaw)}
        </div>
      </ToolDetailPopup>
    </Dialog>
  );
}

/** A centered reading column that scrolls under the dialog's fixed bars. */
export function SkillPage({ children }: { children: ReactNode }) {
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto w-full max-w-3xl space-y-6 px-5 py-6 md:py-8">{children}</div>
    </div>
  );
}

export function SkillDetails({
  raw,
  setRaw,
  skill,
  environmentId,
  root,
  initialProvider,
}: {
  raw: boolean;
  setRaw: (raw: boolean) => void;
  skill: AgentToolsSkill;
  environmentId: EnvironmentId;
  root: string | undefined;
  initialProvider: string;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { files, missing, unsupported } = groupSkillFiles(skill, config?.providers ?? [], root);
  const [choice, setChoice] = useState<string | null>(null);
  const file =
    files.find((f) => f.path === choice) ??
    files.find((f) => f.providers.some((id) => id === initialProvider)) ??
    files[0];
  // Keep the displayed file stable as other providers finish scanning.
  if (file && file.path !== choice) setChoice(file.path);
  const providerLabel = (id: string) => {
    const instance = config?.providers.find((p) => p.instanceId === id);
    return (
      <span key={id} className="inline-flex items-center gap-1.5">
        {instance && (
          <ProviderInstanceIcon
            driverKind={instance.driver}
            displayName={instance.displayName ?? id}
            size="compact"
          />
        )}
        {instance?.displayName ?? id}
      </span>
    );
  };
  const cwd = root ?? config?.cwd;
  const projects = useProjects();
  const personal = file
    ? personalSkillTarget(file.source, file.driver, environmentId, projects)
    : null;
  const fileRoot = personal?.cwd ?? cwd;
  const projectPath =
    personal?.relativePath ?? (file ? projectSkillPath(file.source, file.driver, root) : null);
  return (
    <>
      <div className={cn("shrink-0 space-y-2 px-5 py-3 empty:hidden", file && "border-b")}>
        {cwd &&
          skill.providers.map((id) => (
            <SkillScan
              key={JSON.stringify([id, cwd, skill.name])}
              instanceId={id}
              provider={config?.providers.find((p) => p.instanceId === id)}
              environmentId={environmentId}
              root={root}
              cwd={cwd}
              missing={missing.includes(id)}
            />
          ))}
        {unsupported.map((id) => (
          <p key={id} className="text-xs text-muted-foreground">
            {providerLabel(id)} didn’t return a local file path.
          </p>
        ))}
      </div>
      {file && fileRoot && config ? (
        <SkillFile
          raw={raw}
          setRaw={setRaw}
          origin={file.origin}
          projectPath={projectPath}
          key={JSON.stringify([environmentId, fileRoot, file.path, projectPath])}
          environmentId={environmentId}
          cwd={fileRoot}
          path={file.path}
          editors={config.availableEditors}
          description={file.source.description ?? skill.description}
          providers={
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground">
              {files.length > 1 ? (
                <>
                  <Select<string>
                    value={file.path}
                    onValueChange={(value) => {
                      if (value !== null) setChoice(value);
                    }}
                  >
                    <SelectTrigger aria-label="Skill file" size="sm" className="w-auto">
                      <SelectValue>
                        <span className="flex gap-2">{file.providers.map(providerLabel)}</span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {files.map((group) => (
                        <SelectItem key={group.path} value={group.path}>
                          <span className="flex min-w-0 flex-col gap-1">
                            <span className="flex flex-wrap gap-2">
                              {group.providers.map(providerLabel)}
                            </span>
                            <span className="break-all font-mono text-xs text-muted-foreground">
                              {group.path}
                            </span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {raw && <span className="text-xs">Edits apply only to this file</span>}
                </>
              ) : (
                <>
                  {file.providers.length > 1 && <span className="text-xs">Shared by</span>}
                  {file.providers.map(providerLabel)}
                </>
              )}
            </div>
          }
        />
      ) : !cwd || !skill.providers.length ? (
        <SkillPage>
          <p role="status">The provider or folder for this skill is unavailable.</p>
        </SkillPage>
      ) : null}
    </>
  );
}

function SkillScan({
  environmentId,
  instanceId,
  provider,
  root,
  cwd,
  missing,
}: {
  environmentId: EnvironmentId;
  instanceId: AgentToolsSkill["providers"][number];
  provider: ServerProvider | undefined;
  root: string | undefined;
  cwd: string;
  missing: boolean;
}) {
  const { scanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId,
    instanceId,
    gitCwd: root ?? (provider?.catalogDigest !== provider?.loadedCatalogDigest ? cwd : null),
  });
  return missing ? (
    <MissingSkill
      environmentId={environmentId}
      instanceId={instanceId}
      cwd={cwd}
      scanning={scanning}
      name={provider?.displayName ?? instanceId}
    />
  ) : null;
}

function MissingSkill({
  name,
  environmentId,
  instanceId,
  cwd,
  scanning,
}: {
  environmentId: EnvironmentId;
  instanceId: AgentToolsSkill["providers"][number];
  cwd: string;
  name: string;
  scanning: boolean;
}) {
  const refresh = useAtomCommand(serverEnvironment.refreshProviders);
  const [pending, setPending] = useState(true);
  const rescan = useStableCallback(async () => {
    setPending(true);
    await refresh({ environmentId, input: { instanceId, cwd, fresh: true } });
    setPending(false);
  });
  // tools.list can see a newly installed skill before the cached provider scan expires.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request the missing file metadata once per mounted provider and folder
  useEffect(() => {
    void rescan();
  }, [rescan]);
  return pending || scanning ? (
    <ToolsLoading label="Finding skill file" />
  ) : (
    <div className="space-y-2">
      <p role="status" className="text-sm text-muted-foreground">
        {name} listed this skill but didn’t return its file for this folder.
      </p>
      <Button size="sm" variant="outline" onClick={() => void rescan()}>
        Rescan skills
      </Button>
    </div>
  );
}

function SkillFile({
  origin,
  projectPath,
  raw,
  environmentId,
  cwd,
  path,
  editors,
  description,
  providers,
  setRaw,
}: {
  setRaw: (raw: boolean) => void;
  description: string | undefined;
  providers: ReactNode;
  environmentId: EnvironmentId;
  cwd: string;
  path: string;
  origin: ReturnType<typeof skillOrigin>;
  projectPath: string | null;
  raw: boolean;
  editors: readonly EditorId[];
}) {
  const m = useMessages();
  const relativePath = projectPath ?? path;
  const file = useProjectFileQuery(environmentId, cwd, relativePath, true, m);
  const draft = useAtomValue(optimisticFileAtom(environmentId, cwd, relativePath));
  const [failed, setFailed] = useState(false);
  const onPendingChange: FilePendingListener = useStableCallback(
    (_path: string, _pending: boolean, failure?: boolean) => setFailed(failure === true),
  );
  const writable = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const reason = !writable
    ? "This connection lacks file write permission."
    : file.data?.truncated
      ? "Only part of this file was loaded."
      : origin === "system" || origin === "synced" || origin === "plugin"
        ? "This skill is managed by its provider."
        : !projectPath
          ? origin === "personal"
            ? "This personal skill is outside T3’s projects and tracked folders. To edit it here, add its containing folder as a project on this environment."
            : "Select the project that contains this skill to edit it."
          : file.data?.readOnly
            ? "The environment marked this file as read-only."
            : null;
  const editable = !reason && !file.error;
  const { resolvedTheme } = useTheme();
  const wordWrap = useClientSettings((settings) => settings.wordWrap);
  const open = useOpenInPreferredEditor(environmentId, editors);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b px-5 py-1.5">
        {providers}
        {raw && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  tabIndex={0}
                  className="min-w-0 flex-1 basis-40 truncate font-mono text-xs text-muted-foreground"
                />
              }
            >
              {path}
            </TooltipTrigger>
            <TooltipPopup>
              <span className="break-all font-mono">{path}</span>
            </TooltipPopup>
          </Tooltip>
        )}
        <div className="ms-auto flex shrink-0 items-center gap-2">
          {raw && file.data && (
            <span role="status" className="text-xs text-muted-foreground">
              {!editable ? (
                "Read-only"
              ) : draft?.saved === false ? (
                failed ? (
                  <span className="flex items-center gap-2 text-destructive">
                    Unsaved changes
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        changeFileSaveSession(
                          { environmentId, cwd, relativePath },
                          draft.data.contents,
                        )
                      }
                    >
                      Retry save
                    </Button>
                  </span>
                ) : (
                  "Saving…"
                )
              ) : (
                "Saved"
              )}
            </span>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Reload file"
                  disabled={file.isPending || draft?.saved === false}
                  onClick={() => file.refresh()}
                >
                  <RefreshCwIcon aria-hidden />
                </Button>
              }
            />
            <TooltipPopup>Reload file</TooltipPopup>
          </Tooltip>
          <ToggleGroup
            aria-label="Skill view"
            value={[raw ? "source" : "preview"]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "preview" || value === "source") setRaw(value === "source");
            }}
          >
            <Toggle value="preview">Preview</Toggle>
            <Toggle value="source">Source</Toggle>
          </ToggleGroup>
          {editors.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                const result = await open(path, { exactPath: true });
                setError(
                  result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null,
                );
              }}
            >
              Open in editor
            </Button>
          )}
        </div>
      </div>
      {raw && reason && file.data && (
        <p className="shrink-0 border-b px-5 py-2 text-xs text-muted-foreground">{reason}</p>
      )}
      {error && (
        <p role="alert" className="shrink-0 border-b px-5 py-2 text-destructive">
          {error}
        </p>
      )}
      {file.error ? (
        <SkillPage>
          <p role="alert">{file.error}</p>
        </SkillPage>
      ) : !file.data ? (
        <SkillPage>
          <ToolsLoading label="Loading skill file" />
        </SkillPage>
      ) : !raw ? (
        <SkillPage>
          {description && (
            <p className="border-b pb-6 leading-relaxed text-muted-foreground wrap-anywhere">
              {description}
            </p>
          )}
          {file.data.truncated && <p>Preview truncated</p>}
          <article className="chat-markdown text-sm leading-relaxed wrap-anywhere">
            {renderAppMarkdown(maskMarkdownFrontmatter(file.data.contents))}
          </article>
        </SkillPage>
      ) : editable && projectPath ? (
        <Suspense fallback={<ToolsLoading label="Opening editor" />}>
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <DiffWorkerPoolProvider>
              <EditableFileSurface
                key={resolvedTheme}
                environmentId={environmentId}
                cwd={cwd}
                relativePath={projectPath}
                composerDraftTarget={null}
                contents={file.data.contents}
                resolvedTheme={resolvedTheme}
                wordWrap={wordWrap}
                revealRequestId={0}
                onPostRender={noop}
                onPendingChange={onPendingChange}
                onEditorChange={noop}
              />
            </DiffWorkerPoolProvider>
          </div>
        </Suspense>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto overscroll-contain px-5 py-4 text-xs leading-5 whitespace-pre-wrap wrap-anywhere">
          {file.data.contents}
        </pre>
      )}
    </>
  );
}
