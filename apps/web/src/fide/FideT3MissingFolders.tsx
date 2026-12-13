import { FideT3ThreadFilters, scrollToImportProject, useThreadFilter } from "./FideT3ThreadFilters";
import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import {
  appendBrowsePathSegment,
  hasTrailingPathSeparator,
} from "@t3tools/client-runtime/state/projects";
import { isAbsolutePath } from "@t3tools/shared/path";
import { getEnvironmentBrowsePlatform } from "~/components/CommandPalette.logic";
import { Input } from "~/components/ui/input";
import { useEnvironments } from "~/state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";

import {
  matchesT3Thread,
  type ProjectId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { FolderIcon, ChevronRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
} from "~/components/ui/select";
import { useEnvironmentQuery } from "~/state/query";
import { useProjects } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { newProjectId } from "~/lib/utils";
import { resolveWorkspaceFilePath, normalizeProjectPathForComparison } from "@t3tools/shared/path";
import {
  plural,
  recoveryThreads,
  type FolderRecoveries,
  type FolderRecovery,
  type T3ImportProject,
  type T3ImportThreadOptions,
} from "./t3ImportState";
const BROWSE_SUGGESTION_LIMIT = 8;

export function ImportFolderBrowser({
  action = "Scan folder",
  hint = "Enter a path or browse to the T3 Code home or its userdata folder.",
  disabled = false,
  environmentId,
  query,
  onQueryChange,
  onSelectFolder,
  onCancel,
}: {
  action?: string;
  hint?: string;
  disabled?: boolean;
  environmentId: EnvironmentId;
  query: string;
  onQueryChange: (value: string) => void;
  onSelectFolder: (folder: string) => void;
  onCancel?: (() => void) | undefined;
}) {
  const { environments } = useEnvironments();
  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  const access = useFilesystemReadAccess(environmentId);
  const trimmed = query.trim();
  const browsePath = getFilesystemBrowsePath(
    query,
    getEnvironmentBrowsePlatform(environment?.serverConfig?.environment.platform.os),
    access.canReadFiles,
  );
  const browseQuery = useEnvironmentQuery(
    browsePath.isBrowsing && browsePath.directoryPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: browsePath.directoryPath },
        })
      : null,
  );
  const { visibleEntries, exactEntry } = filterFilesystemBrowseEntries(
    browseQuery.data?.entries ?? [],
    browsePath.filterQuery,
  );
  const resolvedFolder =
    exactEntry?.fullPath ??
    (hasTrailingPathSeparator(trimmed) && browseQuery.data
      ? browseQuery.data.parentPath
      : isAbsolutePath(trimmed) || trimmed.startsWith("~/") || trimmed === "~"
        ? trimmed
        : null);
  const hiddenCount = Math.max(0, visibleEntries.length - BROWSE_SUGGESTION_LIMIT);

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <p className="text-xs text-muted-foreground">{hint}</p>
        <Input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="~/projects/"
          aria-label={hint}
        />
      </div>
      <div className="max-h-48 divide-y overflow-y-auto rounded-md border">
        {browsePath.canBrowseUp && browsePath.parentPath !== null ? (
          <button
            type="button"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/50"
            onClick={() => onQueryChange(browsePath.parentPath!)}
          >
            <FolderIcon className="size-3.5 shrink-0" />
            <span>..</span>
          </button>
        ) : null}
        {visibleEntries.slice(0, BROWSE_SUGGESTION_LIMIT).map((entry) => (
          <button
            type="button"
            key={entry.fullPath}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted/50"
            onClick={() =>
              onQueryChange(appendBrowsePathSegment(browsePath.directoryPath, entry.name))
            }
          >
            <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{entry.name}</span>
          </button>
        ))}
        {browseQuery.error ? (
          <p className="px-3 py-2 text-xs text-destructive">{browseQuery.error}</p>
        ) : browseQuery.isPending && browseQuery.data === null ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">Browsing folders…</p>
        ) : hiddenCount > 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {hiddenCount} more. Keep typing to narrow the list.
          </p>
        ) : !access.canReadFiles ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            This connection cannot browse folders. Enter an absolute path.
          </p>
        ) : visibleEntries.length === 0 && !browsePath.canBrowseUp ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">Enter a folder path to browse.</p>
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-2">
        {onCancel ? (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={disabled || !resolvedFolder}
          onClick={() => {
            if (resolvedFolder) onSelectFolder(resolvedFolder);
          }}
        >
          {action}
        </Button>
      </div>
    </div>
  );
}

interface RecoveryProps {
  environmentId: EnvironmentId;
  projects: ReadonlyArray<T3ImportProject>;
  options: T3ImportThreadOptions;
  recoveries: FolderRecoveries;
  onChange: (id: ProjectId, next: FolderRecovery) => void;
}

export function FideT3MissingFolders({
  environmentId,
  projects,
  options,
  recoveries,
  onChange,
}: RecoveryProps) {
  const missing = projects.filter((p) => p.missingFolder);
  if (!missing.length) return null;
  return (
    <details className="group/missing border-t">
      <summary className="flex list-none cursor-pointer items-center gap-1.5 bg-muted/40 px-3 py-2.5 text-xs font-medium">
        <ChevronRightIcon aria-hidden className="size-3.5 group-open/missing:rotate-90" />
        Projects missing folders ({missing.length})
      </summary>
      <div className="space-y-1 bg-muted/40 px-3 py-2.5">
        <p className="text-xs text-muted-foreground">
          Choose a destination to import these threads. Fide can recover thread history, but the
          original project files are missing or inaccessible.
        </p>
      </div>
      <div className="divide-y">
        {missing.map((project) => (
          <MissingProject
            key={project.sourceProjectId}
            project={project}
            environmentId={environmentId}
            options={options}
            value={recoveries.get(project.sourceProjectId)}
            onChange={(next) => onChange(project.sourceProjectId, next)}
          />
        ))}
      </div>
    </details>
  );
}

function MissingProject({
  project,
  environmentId,
  options,
  value,
  onChange,
}: {
  project: T3ImportProject;
  environmentId: EnvironmentId;
  options: T3ImportThreadOptions;
  value: FolderRecovery | undefined;
  onChange: (value: FolderRecovery) => void;
}) {
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.isScratch);
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const [expanded, setExpanded] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  function toggleExpanded() {
    if (!expanded && row.current) scrollToImportProject(row.current);
    setExpanded(!expanded);
  }
  const [mode, setMode] = useState<"folder" | "create" | null>(null);
  const [query, setQuery] = useState("~/");
  const [name, setName] = useState(project.title);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const threads = recoveryThreads(project, options);
  const { filter, setFilter, input, active } = useThreadFilter();
  const matches = threads.filter((t) => matchesT3Thread(t, input));
  const ids = threads.map((t) => t.sourceThreadId);
  const selected = new Set(ids.filter((id) => value?.selected.has(id)));
  const target = projects.find(
    (p) => p.id === (value?.projectId ?? project.missingFolder?.previousProjectId),
  );
  const all = selected.size > 0 && selected.size === threads.length;
  const validName =
    name.trim() !== "" && !/[/\\\x00]/.test(name) && ![".", ".."].includes(name.trim());
  function choose(projectId: ProjectId) {
    setMode(null);
    setError(null);
    onChange({
      projectId,
      selected: selected.size ? selected : new Set(matches.map((t) => t.sourceThreadId)),
    });
  }
  function pick(next: ReadonlySet<ThreadId>) {
    onChange({ projectId: target?.id ?? null, selected: next });
    if (next.size && !target && !expanded) toggleExpanded();
  }
  async function add(folder: string) {
    if (creating || !mode || (mode === "create" && !validName)) return;
    const root = mode === "create" ? resolveWorkspaceFilePath(name.trim(), folder) : folder;
    const existing = projects.find(
      (p) =>
        normalizeProjectPathForComparison(p.workspaceRoot) ===
        normalizeProjectPathForComparison(root),
    );
    if (existing) {
      if (mode === "folder") choose(existing.id);
      else setError("A project already uses this folder. Choose it from the project list.");
      return;
    }
    setCreating(true);
    setError(null);
    const projectId = newProjectId();
    const result = await create({
      environmentId,
      input: {
        projectId,
        title: mode === "create" ? name.trim() : project.title,
        workspaceRoot: root,
        createWorkspaceRootIfMissing: mode === "create",
        defaultModelSelection: null,
      },
    });
    setCreating(false);
    if (result._tag !== "Success") {
      const cause = squashAtomCommandFailure(result);
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not add this project. Check the folder and try again.",
      );
      return;
    }
    choose(projectId);
  }
  return (
    <div
      ref={row}
      data-import-project=""
      className={expanded ? "min-h-80 space-y-2 px-3 py-2.5" : "space-y-2 px-3 py-2.5"}
    >
      <div className="flex items-center gap-2">
        <Checkbox
          checked={all}
          indeterminate={selected.size > 0 && !all}
          disabled={!threads.length || creating}
          aria-label={`Import threads from ${project.title}`}
          onCheckedChange={() => pick(new Set(all ? [] : ids))}
        />
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={toggleExpanded}
        >
          <ChevronRightIcon
            aria-hidden
            className={expanded ? "size-4 shrink-0 rotate-90" : "size-4 shrink-0"}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{project.title}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {threads.length ? plural(threads.length, "thread") : "Enable in What gets copied"}
            </span>
          </span>
        </button>
        <Button
          size="xs"
          variant="outline"
          disabled={!threads.length || creating}
          className="max-w-[48%]"
          onClick={toggleExpanded}
        >
          <span className="truncate">
            {target ? `To ${target.title}` : expanded ? "Close" : "Choose destination"}
          </span>
        </Button>
      </div>
      {expanded && (
        <div className="space-y-3 pl-6 text-xs">
          <details className="text-muted-foreground">
            <summary className="cursor-pointer">Original folder</summary>
            {project.missingPaths.map((path) => (
              <div className="select-text pt-1 font-mono wrap-anywhere" key={path}>
                {path}
              </div>
            ))}
          </details>
          {threads.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={target?.id ?? null}
                  disabled={creating || !projects.length}
                  onValueChange={(next: ProjectId | null) => {
                    if (next) choose(next);
                  }}
                >
                  <SelectTrigger
                    aria-label={`Destination for ${project.title}`}
                    size="sm"
                    className="max-w-full"
                  >
                    <SelectValue>{() => target?.title ?? "Existing project"}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup alignItemWithTrigger={false}>
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        <span className="min-w-0">
                          <span className="block truncate">{p.title}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {p.workspaceRoot}
                          </span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={creating}
                  onClick={() => {
                    setError(null);
                    setMode("folder");
                  }}
                >
                  Choose folder…
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={creating}
                  onClick={() => {
                    setError(null);
                    setMode("create");
                  }}
                >
                  Create project…
                </Button>
              </div>
              {target && (
                <p className="text-muted-foreground wrap-anywhere">{target.workspaceRoot}</p>
              )}
              {mode && (
                <div className="space-y-2 rounded-md bg-muted/40 p-3">
                  {mode === "create" && (
                    <label className="block space-y-1">
                      Project name
                      <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        disabled={creating}
                      />
                    </label>
                  )}
                  <ImportFolderBrowser
                    environmentId={environmentId}
                    query={query}
                    onQueryChange={setQuery}
                    disabled={creating || (mode === "create" && !validName)}
                    action={
                      creating
                        ? "Adding…"
                        : mode === "create"
                          ? "Create project"
                          : "Add folder as project"
                    }
                    hint={
                      mode === "create"
                        ? "Choose where to create the project folder. The project is created now."
                        : "Choose an existing folder to add as a Fide project now."
                    }
                    onSelectFolder={(folder) => void add(folder)}
                    onCancel={
                      creating
                        ? undefined
                        : () => {
                            setMode(null);
                            setError(null);
                          }
                    }
                  />
                  {error && (
                    <p role="alert" className="text-destructive">
                      {error}
                    </p>
                  )}
                </div>
              )}
              <FideT3ThreadFilters filter={filter} onChange={setFilter} project={project.title} />
              {active && (
                <div className="flex items-center justify-between gap-2">
                  <span>{plural(matches.length, "match", "matches")}</span>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={creating || !matches.length}
                    onClick={() => pick(new Set(matches.map((t) => t.sourceThreadId)))}
                  >
                    Select only matches
                  </Button>
                </div>
              )}
              <div className="space-y-1">
                {matches.map((t) => (
                  <label className="flex items-center gap-2 rounded py-1" key={t.sourceThreadId}>
                    <Checkbox
                      disabled={creating}
                      checked={selected.has(t.sourceThreadId)}
                      onCheckedChange={(checked) => {
                        const next = new Set(selected);
                        if (checked) next.add(t.sourceThreadId);
                        else next.delete(t.sourceThreadId);
                        pick(next);
                      }}
                    />
                    <span className="truncate">{t.title}</span>
                    {t.status === "continued" && (
                      <span className="shrink-0 text-muted-foreground">Separate copy</span>
                    )}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {selected.size > 0 && !target && (
        <p className="pl-6 text-xs text-muted-foreground">
          Choose a destination to import {plural(selected.size, "thread")}.
        </p>
      )}
    </div>
  );
}
