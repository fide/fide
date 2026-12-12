import { useAtomValue } from "@effect/atom-react";
import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import {
  appendBrowsePathSegment,
  hasTrailingPathSeparator,
} from "@t3tools/client-runtime/state/projects";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type FideT3ImportRunResult,
  type ProjectId,
  WS_METHODS,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { getEnvironmentBrowsePlatform } from "~/components/CommandPalette.logic";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironments } from "~/state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { matchesImportFolder } from "./importActions";
import { groupNames, reviewedProjects, importCounts, selection } from "./t3ImportState";

export const t3Available = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:t3-import:available",
  tag: WS_METHODS.fideT3ImportAvailable,
  idleTtlMs: 0,
});
export const t3Scan = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:t3-import:scan",
  tag: WS_METHODS.fideT3ImportScan,
  idleTtlMs: 0,
});
const run = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:t3-import:run",
  tag: WS_METHODS.fideT3ImportRun,
});

interface Props {
  environmentId: EnvironmentId;
  label: string;
  welcome: boolean;
  workspaceRoot?: string | undefined;
  allowCustomT3Home?: boolean | undefined;
  initialCustomFolder?: boolean | undefined;
  defaultAvailable?: boolean | undefined;
  onImported?: () => void;
}

const BROWSE_SUGGESTION_LIMIT = 8;

export function useCanImport(environmentId: EnvironmentId | null) {
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return read && operate;
}

export function useImportAccess(environmentId: EnvironmentId | null, supported: boolean) {
  const admin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const files = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canImport = useCanImport(environmentId);
  const checkT3 = environmentId !== null && supported && admin && files && canImport;
  const query = useEnvironmentQuery(checkT3 ? t3Available({ environmentId, input: {} }) : null);
  return {
    canImport,
    canCheckT3: checkT3,
    checkingT3: Boolean(checkT3 && !query.isSuccess && !query.error),
    t3: query.isSuccess && query.data === true,
    query,
  };
}

function T3HomeFolderBrowser({
  environmentId,
  query,
  onQueryChange,
  onSelectFolder,
  onCancel,
}: {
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
        <p className="text-xs text-muted-foreground">
          Enter or browse to a T3 Code home folder (or its <code>userdata</code> folder) on this
          environment.
        </p>
        <Input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="~/.t3 or /path/to/t3-home"
          aria-label="T3 Code home folder"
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
          disabled={!resolvedFolder}
          onClick={() => {
            if (resolvedFolder) onSelectFolder(resolvedFolder);
          }}
        >
          Scan folder
        </Button>
      </div>
    </div>
  );
}

export function FideT3Picker({
  environmentId,
  workspaceRoot,
  label,
  welcome,
  allowCustomT3Home,
  initialCustomFolder,
  defaultAvailable,
  busy,
  setBusy,
  onImported,
  close,
}: Props & { busy: boolean; setBusy: (value: boolean) => void; close: () => void }) {
  const [t3Home, setT3Home] = useState<string | undefined>(undefined);
  const [pickingFolder, setPickingFolder] = useState(
    Boolean(allowCustomT3Home && initialCustomFolder),
  );
  const [folderQuery, setFolderQuery] = useState("~/");
  const scanInput = t3Home ? { t3Home } : {};
  const query = useEnvironmentQuery(
    pickingFolder ? null : t3Scan({ environmentId, input: scanInput }),
  );
  const execute = useAtomCommand(run, { reportFailure: false, reportDefect: false });
  const [chosen, setChosen] = useState<ReadonlySet<ProjectId> | null>(null);
  const [enable, setEnable] = useState(welcome);
  const [result, setResult] = useState<FideT3ImportRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const groupsOff = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.threadGroupsEnabled === false,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const projects = reviewedProjects(query, error).filter((p) =>
    matchesImportFolder(p.workspaceRoot, workspaceRoot),
  );
  const eligible = projects.filter((p) => p.eligible > 0);
  const all = new Set(eligible.map((p) => p.sourceProjectId));
  const selected = chosen ?? (workspaceRoot ? all : new Set<ProjectId>());
  const { input, offerGroups, count } = selection(
    projects,
    selected,
    canChange && groupsOff,
    enable,
    t3Home,
  );
  const counts = importCounts(result?.projects ?? projects);
  function switchHome(nextHome: string | undefined) {
    setT3Home(nextHome);
    setPickingFolder(false);
    setChosen(null);
    setResult(null);
    setError(null);
  }
  async function confirm() {
    if (!input || busy || !query.data || !query.isSuccess) return;
    setBusy(true);
    setError(null);
    const outcome = await execute({
      environmentId,
      input,
    });
    setBusy(false);
    if (outcome._tag === "Success") {
      setResult(outcome.value);
      onImported?.();
    } else {
      const failure = squashAtomCommandFailure(outcome);
      setError(
        failure instanceof Error
          ? failure.message
          : "Import interrupted. Rescan to see which threads were copied.",
      );
      onImported?.();
    }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Import from T3 Code</DialogTitle>
        <DialogDescription>
          Copy user and assistant messages into {label}. Attachments, plans, tools and credentials
          stay in T3 Code. Anyone with project access can read the copies. Replies start independent
          sessions.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-3 text-sm">
          {allowCustomT3Home && !pickingFolder ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
              <span className="min-w-0 truncate text-muted-foreground">
                Source: <span className="font-mono text-foreground">{t3Home ?? "~/.t3"}</span>
              </span>
              <div className="flex items-center gap-1.5">
                {t3Home && defaultAvailable ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => switchHome(undefined)}
                  >
                    Use ~/.t3
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => {
                    setFolderQuery(t3Home ? `${t3Home.replace(/\/+$/, "")}/` : "~/");
                    setPickingFolder(true);
                  }}
                >
                  Change folder…
                </Button>
              </div>
            </div>
          ) : null}
          {pickingFolder ? (
            <T3HomeFolderBrowser
              environmentId={environmentId}
              query={folderQuery}
              onQueryChange={setFolderQuery}
              onSelectFolder={(folder) => switchHome(folder)}
              onCancel={t3Home || defaultAvailable ? () => setPickingFolder(false) : undefined}
            />
          ) : (
            <>
              {!result && !query.isPending && (query.error || error) ? (
                <div role="alert" className="text-destructive">
                  {error ?? query.error}
                </div>
              ) : null}
              {query.isPending ? (
                <p role="status">Reading T3 Code projects…</p>
              ) : result ? (
                <p role="status">
                  Imported {counts.imported} {counts.imported === 1 ? "thread" : "threads"}
                  {counts.settled > 0 ? ` (${counts.settled} settled)` : ""}.
                </p>
              ) : query.isSuccess && !error && eligible.length === 0 ? (
                <p>No new threads to import.</p>
              ) : null}
              {!pickingFolder &&
                !result &&
                projects.map(
                  (p) =>
                    p.missingPaths.length > 0 && (
                      <p key={p.sourceProjectId} className="break-all">
                        {p.title} · {p.unavailable} skipped. Unavailable folders:{" "}
                        {p.missingPaths.join(", ")}
                      </p>
                    ),
                )}
              {!pickingFolder &&
              !result &&
              !query.isPending &&
              !error &&
              !query.error &&
              eligible.length > 0 ? (
                <>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      setChosen(
                        eligible.every((p) => selected.has(p.sourceProjectId)) ? new Set() : all,
                      )
                    }
                  >
                    {eligible.every((p) => selected.has(p.sourceProjectId))
                      ? "Clear selection"
                      : "Select all"}
                  </Button>
                  <div className="max-h-[35vh] divide-y overflow-y-auto">
                    {eligible.map((p) => (
                      <label key={p.sourceProjectId} className="flex items-start gap-3 py-2">
                        <Checkbox
                          disabled={busy}
                          checked={selected.has(p.sourceProjectId)}
                          onCheckedChange={(checked) => {
                            const next = new Set(selected);
                            if (checked) next.add(p.sourceProjectId);
                            else next.delete(p.sourceProjectId);
                            setChosen(next);
                          }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{p.title}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {p.workspaceRoot}
                          </span>
                          {p.worktrees > 0 && (
                            <span className="block text-xs">
                              {p.worktrees} using shared worktrees. Both apps edit the same files.
                              Removing a worktree affects both.
                            </span>
                          )}
                          {providers &&
                            p.providerIds
                              .filter(
                                (id) =>
                                  !providers.some(
                                    (provider) =>
                                      provider.instanceId === id &&
                                      provider.enabled &&
                                      provider.installed &&
                                      provider.status === "ready",
                                  ),
                              )
                              .map((id) => (
                                <span key={id} className="block text-xs">
                                  Provider {id} isn’t ready. Configure it or choose another before
                                  replying.
                                </span>
                              ))}
                          {p.groups.length > 0 && (
                            <span className="block truncate text-xs text-muted-foreground">
                              Groups · {groupNames(p.groups)}
                            </span>
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {p.eligible} {p.eligible === 1 ? "thread" : "threads"}
                        </span>
                      </label>
                    ))}
                  </div>
                  {offerGroups && (
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={enable}
                        disabled={busy}
                        onCheckedChange={(value) => setEnable(Boolean(value))}
                      />
                      Enable Thread groups for this environment
                    </label>
                  )}
                </>
              ) : null}
              {!pickingFolder && counts.unreadable > 0 && (
                <p>
                  {counts.unreadable} skipped because their conversation history could not be read.
                </p>
              )}
              {!pickingFolder && result && counts.unavailable > 0 && (
                <p>{counts.unavailable} skipped because folders are unavailable.</p>
              )}
              {!pickingFolder && counts.alreadyImported > 0 && (
                <p>{counts.alreadyImported} already imported.</p>
              )}
              {!pickingFolder && counts.active > 0 && (
                <p>{counts.active} busy. Try again after the current turns finish.</p>
              )}
              {!pickingFolder && counts.ambiguous > 0 && (
                <p>
                  {counts.ambiguous} skipped because they overlap with previously imported sessions.
                </p>
              )}
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" disabled={busy} onClick={close}>
          {result ? "Done" : "Close"}
        </Button>
        {!pickingFolder && !result && !query.isPending && (query.error || error) ? (
          <Button
            disabled={busy}
            onClick={() => {
              setError(null);
              query.refresh();
            }}
          >
            Retry
          </Button>
        ) : !pickingFolder && !result && eligible.length > 0 ? (
          <Button disabled={busy || !input || query.isPending} onClick={() => void confirm()}>
            {busy ? "Importing…" : `Import ${count} ${count === 1 ? "thread" : "threads"}`}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
