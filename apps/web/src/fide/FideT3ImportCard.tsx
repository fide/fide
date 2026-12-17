import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { runStream } from "@t3tools/client-runtime/rpc";
import { FideImportWorkspace } from "./FideImportWorkspace";
import { Checkbox } from "~/components/ui/checkbox";
import {
  createEnvironmentCommand,
  createEnvironmentRpcQueryAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  type EnvironmentId,
  DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  type EnvironmentMachineKind,
  type FideT3ImportContentOptions,
  type FideT3ImportRunInput,
  type FideT3ImportRunResult,
  type FideT3ImportProgress,
  type FideT3ImportScanResult,
  WS_METHODS,
} from "@t3tools/contracts";
import { FolderIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { Button } from "~/components/ui/button";
import {
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery } from "~/state/query";

import { useEnvironmentScope, useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { ImportFolderBrowser, FideT3MissingFolders } from "./FideT3MissingFolders";
import { matchesImportFolder } from "./importActions";
import { FideT3ProjectList, FideT3UpToDate } from "./FideT3ProjectList";
import {
  ImportProgress,
  ImportResultSummary,
  SkippedSummary,
  WhatGetsCopiedCard,
} from "./FideT3ImportSections";
import {
  resumeInput,
  remainingSelection,
  buildRunInput,
  DEFAULT_T3_IMPORT_THREAD_OPTIONS,
  importActionLabel,
  importCounts,
  importOutcome,
  isStaleImportScanError,
  mergeImportRunResult,
  NO_SETTINGS_EXCLUSIONS,
  optInCounts,
  reconcileSelections,
  remainingThreadCount,
  reviewedProjects,
  recoveryThreads,
  selectedThreadCount,
  setAllProjects,
  settingsSelection,
  searchImportProjects,
  isThreadSelected,
  toggleThread,
  withProjectSelection,
  threadOptionsInput,
  threadSelectionFor,
  threadSelectionState,
  type FolderRecoveries,
  type ProjectSelections,
  type SettingsExclusions,
  type T3ImportThreadOptions,
} from "./t3ImportState";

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
const countItems = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:t3-import:counts",
  tag: WS_METHODS.fideT3ImportCounts,
  idleTtlMs: 0,
});
const run = createEnvironmentCommand(connectionAtomRuntime, {
  label: "environment-command:t3-import:run",
  execute: ({
    request,
    closed,
    report,
  }: {
    request: FideT3ImportRunInput;
    closed: AbortSignal;
    report: (event: FideT3ImportProgress) => boolean;
  }) =>
    runStream(WS_METHODS.fideT3ImportRun, request).pipe(
      Stream.takeUntil(report),
      Stream.interruptWhen(
        Effect.callback<void>((resume) => {
          const stop = () => resume(Effect.void);
          if (closed.aborted) return stop();
          closed.addEventListener("abort", stop, { once: true });
          return Effect.sync(() => closed.removeEventListener("abort", stop));
        }),
      ),
      Stream.runDrain,
    ),
});

interface Props {
  environmentId: EnvironmentId;
  label: string;
  machineKind: EnvironmentMachineKind;
  workspaceRoot?: string | undefined;
  allowCustomT3Home?: boolean | undefined;
  initialCustomFolder?: boolean | undefined;
  defaultAvailable?: boolean | undefined;
  onImported?: () => void;
}

function useCanImport(environmentId: EnvironmentId | null) {
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return read && operate;
}

export function useImportableEnvironments<T extends { readonly environmentId: EnvironmentId }>(
  environments: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const readable = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  return environments.filter(
    (environment) =>
      readable.has(environment.environmentId) && operable.has(environment.environmentId),
  );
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

export function FideT3Picker({
  environmentId,
  workspaceRoot,
  label,
  machineKind,
  allowCustomT3Home,
  initialCustomFolder,
  defaultAvailable,
  busy,
  setBusy,
  onImported,
  onBack,
  close,
}: Props & {
  busy: boolean;
  setBusy: (value: boolean) => void;
  onBack?: (() => void) | undefined;
  close: () => void;
}) {
  const [t3Home, setT3Home] = useState<string | undefined>(undefined);
  const [pickingFolder, setPickingFolder] = useState(
    Boolean(allowCustomT3Home && initialCustomFolder),
  );
  const [folderQuery, setFolderQuery] = useState("~/");
  const [content, setContent] = useState<FideT3ImportContentOptions>(
    DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  );
  const [threadOptions, setThreadOptions] = useState<T3ImportThreadOptions>(
    DEFAULT_T3_IMPORT_THREAD_OPTIONS,
  );
  const [search, setSearch] = useState("");
  const [visibleThreads, setVisibleThreads] = useState(50);
  const [indexed, setIndexed] = useState(false);
  const scanInput = {
    ...(t3Home ? { t3Home } : {}),
    ...threadOptionsInput(threadOptions, content),
  };
  const query = useEnvironmentQuery(
    pickingFolder
      ? null
      : t3Scan({
          environmentId,
          input: indexed ? { ...scanInput, includeThreadIndex: true } : scanInput,
        }),
  );
  // Changing an option rescans under a new key. Keep the last scan on screen, marked as updating,
  // so the controls the user is changing stay put instead of collapsing into a loading state.
  const [lastScan, setLastScan] = useState<{ readonly scan: FideT3ImportScanResult } | null>(null);
  if (query.isSuccess && lastScan?.scan !== query.data) setLastScan({ scan: query.data });
  const refreshing = query.isPending && !query.error && lastScan !== null;
  const execute = useAtomCommand(run, { reportFailure: false, reportDefect: false });
  const [recoveries, setRecoveries] = useState<FolderRecoveries>(new Map());
  const [selections, setSelections] = useState<ProjectSelections>(new Map());
  const [settingsExcluded, setSettingsExcluded] =
    useState<SettingsExclusions>(NO_SETTINGS_EXCLUSIONS);
  const [result, setResult] = useState<{
    run: FideT3ImportRunResult;
    input: FideT3ImportRunInput;
    count: number;
    summary: ReturnType<typeof importOutcome>;
  } | null>(null);
  const [progress, setProgress] = useState<{
    readonly processed: number;
    readonly total: number;
    readonly stopping: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState(false);
  const autoRescannedAtRef = useRef<number | null>(null);
  const activeImport = useRef<AbortController | null>(null);
  const stopRequestedRef = useRef(false);
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop the active import if the dialog unmounts
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeImport.current?.abort();
      stopRequestedRef.current = true;
    };
  }, []);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const scan = query.isSuccess ? query.data : refreshing ? (lastScan?.scan ?? null) : null;
  const projects = reviewedProjects(
    {
      isPending: !refreshing && query.isPending,
      isSuccess: query.isSuccess || refreshing,
      data: scan,
    },
    error,
  ).filter((p) => matchesImportFolder(p.workspaceRoot, workspaceRoot));
  const regular = projects.filter(
    (p) =>
      p.eligible > 0 ||
      (!p.missingFolder &&
        (!p.alreadyImported || p.active || p.ambiguous || p.deleted || p.continued)),
  );
  const counts = importCounts(projects);
  const eligible = projects.filter((p) => p.eligible > 0);
  // Provider and MCP settings are environment-wide, so a folder-scoped import leaves them alone.
  const settingsAccess = canChange && canManage && !workspaceRoot;
  const settingsPreview = settingsAccess ? (scan?.settings ?? null) : null;
  const settingsError = settingsAccess ? (scan?.settingsError ?? null) : null;
  const settings = settingsSelection(settingsPreview, settingsExcluded);
  const { input, count } = buildRunInput({
    recoveries,
    projects,
    selections,
    content,
    threadOptions,
    t3Home,
    settings,
  });
  const [showCounts, setShowCounts] = useState(false);
  const [firstProject, ...restProjects] = input?.projects ?? [];
  const preview = useEnvironmentQuery(
    showCounts && firstProject && !refreshing && !busy && !result && !pickingFolder
      ? countItems({
          environmentId,
          input: { ...scanInput, threadCount: count, projects: [firstProject, ...restProjects] },
        })
      : null,
  );
  const stalePreviewError = showCounts && !refreshing && isStaleImportScanError(preview.error);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-rescan once when a count request hits a stale scan revision
  useEffect(() => {
    if (!stalePreviewError) return;
    if (autoRescannedAtRef.current === query.dataUpdatedAt) return;
    autoRescannedAtRef.current = query.dataUpdatedAt;
    query.refresh();
  }, [stalePreviewError, query]);
  const withSettings = settings !== undefined;
  const reviewing =
    !busy &&
    !result &&
    !pickingFolder &&
    !error &&
    !query.error &&
    (refreshing || (!query.isPending && query.isSuccess));
  const showSettings = settingsPreview !== null || settingsError !== null;
  const allSelected = eligible.every(
    (p) =>
      threadSelectionState(threadSelectionFor(selections, p.sourceProjectId), p.eligible) ===
      "checked",
  );
  const sharedWorktrees = eligible.some(
    (p) =>
      p.worktrees > 0 &&
      selectedThreadCount(threadSelectionFor(selections, p.sourceProjectId), p.eligible) > 0,
  );
  function switchHome(nextHome: string | undefined) {
    setShowCounts(false);
    setT3Home(nextHome);
    setPickingFolder(false);
    setLastScan(null);
    setRecoveries(new Map());
    setSelections(new Map());
    setThreadOptions(DEFAULT_T3_IMPORT_THREAD_OPTIONS);
    setIndexed(false);
    setSearch("");
    setSettingsExcluded(NO_SETTINGS_EXCLUSIONS);
    setResult(null);
    setError(null);
    setStaleNotice(false);
  }
  function changeThreadOptions(next: T3ImportThreadOptions) {
    setShowCounts(false);
    setSelections(reconcileSelections(selections, next, false));
    setThreadOptions(next);
  }
  function changeContent(next: FideT3ImportContentOptions) {
    setShowCounts(false);
    setSelections(reconcileSelections(selections, threadOptions, true));
    setContent(next);
  }
  function requestStop() {
    stopRequestedRef.current = true;
    setProgress((current) => (current ? { ...current, stopping: true } : current));
  }
  function rescan() {
    setError(null);
    setStaleNotice(false);
    setResult(null);
    setLastScan(null);
    query.refresh();
  }
  async function startImport(
    input: FideT3ImportRunInput,
    count: number,
    previous: FideT3ImportRunResult | null,
  ) {
    stopRequestedRef.current = false;
    setBusy(true);
    setResult(null);
    setError(null);
    setStaleNotice(false);
    const left = previous ? remainingThreadCount(previous) : count;
    if (count) setProgress({ processed: count - left, total: count, stopping: false });
    // A promise `finally` keeps this component inside React Compiler, which rejects try/finally.
    await runImport(input, count, previous).finally(() => {
      if (mountedRef.current) {
        setBusy(false);
        setProgress(null);
      }
    });
  }
  async function confirm() {
    if (!input || busy || !scan || refreshing) return;
    await startImport(input, count, null);
  }
  async function resume() {
    if (!result?.summary.remaining || busy) return;
    await startImport(result.input, result.count, result.run);
  }
  async function runImport(
    input: FideT3ImportRunInput,
    count: number,
    previous: FideT3ImportRunResult | null,
  ) {
    function finish(run: FideT3ImportRunResult) {
      const summary = importOutcome(run, count);
      if (summary.needsReview) {
        setResult({ run, input, count, summary });
        return;
      }
      close();
      const [title, ...details] = summary.lines;
      toastManager.add({
        type: "success",
        title: title ?? "Already up to date",
        description: [label, ...details].join(" · "),
      });
    }
    let queue: FideT3ImportRunResult["remainingThreads"] = [];
    let latest: Exclude<FideT3ImportProgress, { type: "selected" }> | undefined;
    const lifetime = new AbortController();
    activeImport.current = lifetime;
    const outcome = await execute({
      environmentId,
      input: {
        closed: lifetime.signal,
        request: resumeInput(input, previous?.remainingThreads ?? null),
        report(event) {
          if (event.type === "selected") {
            queue = event.queue;
            return !mountedRef.current;
          }
          latest = event;
          if (mountedRef.current)
            setProgress({
              processed:
                count - remainingThreadCount({ remainingThreads: queue }) + event.processed,
              total: count,
              stopping: stopRequestedRef.current,
            });
          return stopRequestedRef.current || !mountedRef.current;
        },
      },
    });
    activeImport.current = null;
    if (latest || outcome._tag !== "Success" || lifetime.signal.aborted) onImported?.();
    if (!mountedRef.current) return;
    if (outcome._tag !== "Success") {
      const failure = squashAtomCommandFailure(outcome);
      const message = failure instanceof Error ? failure.message : null;
      if (isStaleImportScanError(message)) {
        setShowCounts(false);
        setStaleNotice(true);
        query.refresh();
        return;
      }
      setError(message ?? "Import interrupted. Rescan to see which threads were copied.");
    }
    if (latest) {
      const remainingThreads =
        latest.type === "complete" ? [] : remainingSelection(queue, latest.processed);
      finish(mergeImportRunResult(previous, { ...latest.result, remainingThreads }));
    } else if (outcome._tag === "Success")
      setError("Import interrupted. Rescan to see which threads were copied.");
  }
  const failed = !pickingFolder && !result && !query.isPending && (query.error || error);
  const runError = result ? error : null;
  if (reviewing) {
    const filtering = Boolean(search.trim());
    const matches = searchImportProjects(regular, scan?.threadIndex, search);
    const available = projects.map((p) => p.eligible + recoveryThreads(p, threadOptions).length);
    return (
      <FideImportWorkspace
        title="Import from T3 Code"
        unit="project"
        total={available.filter((n) => n > 0).length}
        threads={available.reduce((sum, n) => sum + n, 0)}
        label={label}
        machineKind={machineKind}
        onBack={onBack}
        selected={input?.projects.length ?? 0}
        selectedThreads={count}
        updatedAt={query.dataUpdatedAt}
        refreshing={refreshing}
        onRefresh={() => {
          setShowCounts(false);
          setStaleNotice(false);
          query.refresh();
        }}
        search={search}
        placeholder="Search projects, folders or threads"
        onSearch={(value) => {
          setSearch(value);
          setVisibleThreads(50);
          if (value.trim()) setIndexed(true);
        }}
        options={
          <>
            {allowCustomT3Home ? (
              <div className="space-y-1">
                <span className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
                  <FolderIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="wrap-anywhere">{t3Home ?? "~/.t3"}</span>
                </span>
                <div className="flex items-center gap-1.5">
                  {t3Home && defaultAvailable ? (
                    <Button variant="ghost" size="xs" onClick={() => switchHome(undefined)}>
                      Use ~/.t3
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setFolderQuery(t3Home ? `${t3Home.replace(/\/+$/, "")}/` : "~/");
                      setPickingFolder(true);
                    }}
                  >
                    Change folder
                  </Button>
                </div>
              </div>
            ) : null}
            {(projects.length > 0 || showSettings) && (
              <WhatGetsCopiedCard
                threadCount={count}
                settings={settingsPreview}
                settingsError={settingsError}
                excluded={settingsExcluded}
                onExcludedChange={setSettingsExcluded}

                counts={optInCounts(projects)}
                options={threadOptions}
                onOptionsChange={changeThreadOptions}
                itemCounts={showCounts ? preview.data : null}
                counting={showCounts && preview.isPending}
                countError={showCounts ? preview.error : null}
                onCount={
                  count && !refreshing
                    ? () => (showCounts ? preview.refresh() : setShowCounts(true))
                    : undefined
                }
                onRescan={
                  !refreshing
                    ? () => {
                        setStaleNotice(false);
                        query.refresh();
                      }
                    : undefined
                }
                content={content}
                onContentChange={changeContent}
                sharedWorktrees={sharedWorktrees}
              />
            )}
          </>
        }
        toolbar={
          <Button
            variant="ghost"
            size="xs"
            disabled={
              refreshing ||
              (filtering
                ? !matches.threads.length && !matches.visible.some((p) => p.eligible)
                : !eligible.length && !count)
            }
            onClick={() => {
              setShowCounts(false);
              setSelections(
                filtering ? matches.selections : setAllProjects(projects, !allSelected),
              );
              if (filtering || allSelected) setRecoveries(new Map());
            }}
          >
            {filtering
              ? "Select only matches"
              : allSelected && count
                ? "Clear selection"
                : "Select all"}
          </Button>
        }
        actions={
          <>
            {withSettings && (
              <p className="w-full text-xs text-warning-foreground sm:hidden">
                Includes saved keys and commands. Only import from a trusted source.
              </p>
            )}
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button disabled={refreshing || !input} onClick={() => void confirm()}>
              {importActionLabel(count, withSettings)}
            </Button>
          </>
        }
      >
        <div inert={refreshing}>
          {staleNotice && (
            <div
              role="status"
              className="mx-2 mb-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
            >
              {refreshing
                ? "T3 Code changed since the last scan. Rescanning…"
                : "T3 Code changed since the last scan. List refreshed; review your selection and import again."}
            </div>
          )}
          {!projects.length && !filtering && (
            <p className="p-3 text-muted-foreground">No new or updated threads.</p>
          )}
          <FideT3ProjectList
            environmentId={environmentId}
            t3Home={t3Home}
            content={content}
            threadOptions={threadOptions}
            projects={matches.visible}
            selections={selections}
            onChange={(next) => {
              setShowCounts(false);
              setSelections(next);
            }}
          />
          {matches.threads.length > 0 && (
            <h3 className="px-3 py-2 text-xs text-muted-foreground">
              Matching threads ({matches.threads.length})
            </h3>
          )}
          {matches.threads.slice(0, visibleThreads).map((thread) => {
            const { project, sourceProjectId: id } = thread;
            const selection = threadSelectionFor(selections, id);
            return (
              <label
                key={thread.sourceThreadId}
                className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 hover:bg-muted/40"
              >
                <Checkbox
                  checked={isThreadSelected(selection, thread.sourceThreadId)}
                  onCheckedChange={(checked) => {
                    setShowCounts(false);
                    setSelections(
                      withProjectSelection(
                        selections,
                        id,
                        toggleThread(selection, thread, Boolean(checked), project.eligible),
                      ),
                    );
                  }}
                />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{thread.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {project.title}
                    {thread.groupName && " · " + thread.groupName}
                  </span>
                </span>
              </label>
            );
          })}
          {matches.threads.length > visibleThreads && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setVisibleThreads(visibleThreads + 50)}
            >
              Show more threads
            </Button>
          )}
          {filtering && !refreshing && !matches.visible.length && !matches.threads.length && (
            <p className="p-3 text-muted-foreground">No matching projects or threads.</p>
          )}
          {!filtering && (
            <>
              {counts.alreadyImported > 0 && (
                <FideT3UpToDate
                  environmentId={environmentId}
                  projects={projects}
                  count={counts.alreadyImported}
                  input={scanInput}
                />
              )}
              <FideT3MissingFolders
                environmentId={environmentId}
                projects={projects}
                options={threadOptions}
                recoveries={recoveries}
                onChange={(id, next) => {
                  setShowCounts(false);
                  setRecoveries((current) => new Map(current).set(id, next));
                }}
              />
              <div className="px-3 py-2">
                <SkippedSummary counts={counts} />
              </div>
            </>
          )}
        </div>
      </FideImportWorkspace>
    );
  }

  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center gap-2 pr-6">
          <DialogTitle>
            {result
              ? runError
                ? "Import interrupted"
                : result.summary.remaining
                  ? "Import stopped"
                  : "Import needs attention"
              : "Import from T3 Code"}
          </DialogTitle>
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground">
            <EnvironmentMachineIcon
              aria-hidden
              kind={machineKind}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">{label}</span>
          </span>
        </div>
        <DialogDescription>
          {pickingFolder
            ? "Choose the folder that holds your T3 Code history."
            : busy || result
              ? "Your original T3 Code history stays intact."
              : "Choose what to copy into Fide on this environment."}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-3 text-sm">
          {allowCustomT3Home && !pickingFolder && !busy && !result ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
                <FolderIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="wrap-anywhere">{t3Home ?? "~/.t3"}</span>
              </span>
              <div className="flex items-center gap-1.5">
                {t3Home && defaultAvailable ? (
                  <Button variant="ghost" size="xs" onClick={() => switchHome(undefined)}>
                    Use ~/.t3
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="xs"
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
          {failed || runError ? (
            <div role="alert" className="text-destructive">
              {runError ?? error ?? query.error}
            </div>
          ) : null}
          {pickingFolder ? (
            <ImportFolderBrowser
              environmentId={environmentId}
              query={folderQuery}
              onQueryChange={setFolderQuery}
              onSelectFolder={(folder) => switchHome(folder)}
              onCancel={t3Home || defaultAvailable ? () => setPickingFolder(false) : undefined}
            />
          ) : busy ? (
            progress ? (
              <ImportProgress progress={progress} />
            ) : (
              <p role="status">Importing settings…</p>
            )
          ) : result ? (
            <ImportResultSummary result={result.run} summary={result.summary} />
          ) : query.isPending && !refreshing ? (
            <p role="status">Reading T3 Code projects…</p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        {onBack && !result && !busy ? (
          <Button variant="ghost" className="mr-auto" onClick={onBack}>
            Back
          </Button>
        ) : null}
        {busy ? (
          progress && (
            <Button variant="outline" disabled={progress.stopping} onClick={requestStop}>
              {progress.stopping ? "Stopping…" : "Stop"}
            </Button>
          )
        ) : (
          <Button variant="outline" onClick={close}>
            {result ? (result.summary.remaining ? "Close" : "Done") : "Close"}
          </Button>
        )}
        {failed ? (
          <Button disabled={busy} onClick={rescan}>
            {(error ?? query.error)?.includes("Rescan") ? "Rescan" : "Retry"}
          </Button>
        ) : !busy && result?.summary.remaining ? (
          <Button onClick={() => void resume()}>{runError ? "Retry" : "Resume"}</Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
