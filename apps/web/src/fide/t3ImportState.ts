import { matchesT3ThreadText } from "@t3tools/contracts";
import type {
  FideT3ImportListThreadsInput,
  FideT3ImportListThreadsResult,
  FideT3ImportContentOptions,
  FideT3ImportCounts,
  FideT3ImportProjectSelection,
  FideT3ImportRemainingProject,
  FideT3ImportRunInput,
  FideT3ImportRunResult,
  FideT3ImportScanResult,
  FideT3ImportSettingsPreview,
  FideT3ImportSettingsSelection,
  FideT3ImportThreadItem,
  FideT3ImportThreadStatus,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";

type Projects = NonNullable<FideT3ImportScanResult>["projects"];
export type T3ImportProject = Projects[number];

export const MOVE_FROM_T3_DOCS_URL = "https://fide.work/docs/environments#move-from-t3-code";

export function shouldShowOtherMachineT3Hint(state: {
  readonly checked: boolean;
  readonly isSuccess: boolean;
  readonly data: boolean | null;
  readonly error: string | null;
}): boolean {
  return state.checked && state.isSuccess && !state.error && state.data === false;
}

export function canChooseCustomT3Home(
  allowCustomT3Home: boolean | undefined,
  canCheckT3: boolean,
): boolean {
  return Boolean(allowCustomT3Home && canCheckT3);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

// Choices that change which threads are eligible. Scan, list, run and every
// continuation send the same values so counts, rows and the imported set agree.
export interface T3ImportThreadOptions {
  readonly includeDeleted: boolean;
  readonly copyContinued: boolean;
}

export const DEFAULT_T3_IMPORT_THREAD_OPTIONS: T3ImportThreadOptions = {
  includeDeleted: false,
  copyContinued: true,
};

export function threadOptionsInput(
  options: T3ImportThreadOptions,
  content: FideT3ImportContentOptions,
): {
  readonly includeDeleted?: boolean;
  readonly copyContinued?: boolean;
  readonly content: FideT3ImportContentOptions;
} {
  return {
    ...(options.includeDeleted ? { includeDeleted: true } : {}),
    ...(options.copyContinued ? { copyContinued: true } : {}),
    content,
  };
}

export function isEligibleStatus(
  status: FideT3ImportThreadStatus,
  options: T3ImportThreadOptions,
): boolean {
  if (status === "deleted") return options.includeDeleted;
  if (status === "continued") return options.copyContinued;
  return true;
}

// Thread selection within one project. "all" counts every eligible thread, including pages not
// loaded yet, so the exact count never depends on how far the user scrolled. Each picked thread
// keeps its status so a picker can drop it when an option makes it ineligible.
type PickedThreads = ReadonlyMap<ThreadId, FideT3ImportThreadStatus>;
export type ThreadSelection =
  | { readonly mode: "all"; readonly excluded: PickedThreads }
  | { readonly mode: "none"; readonly included: PickedThreads };

export const ALL_THREADS: ThreadSelection = { mode: "all", excluded: new Map() };
export const NO_THREADS: ThreadSelection = { mode: "none", included: new Map() };

export type CheckState = "checked" | "unchecked" | "indeterminate";

export function selectedThreadCount(selection: ThreadSelection, eligible: number): number {
  return selection.mode === "all"
    ? Math.max(0, eligible - selection.excluded.size)
    : Math.min(eligible, selection.included.size);
}

export function threadSelectionState(selection: ThreadSelection, eligible: number): CheckState {
  const count = selectedThreadCount(selection, eligible);
  return count === 0 ? "unchecked" : count >= eligible ? "checked" : "indeterminate";
}

export function isThreadSelected(selection: ThreadSelection, threadId: ThreadId): boolean {
  return selection.mode === "all"
    ? !selection.excluded.has(threadId)
    : selection.included.has(threadId);
}

export const EMPTY_FILTER = { query: "", field: "updatedAt", from: "", through: "" } as const;
export type ThreadFilter = {
  query: string;
  field: "createdAt" | "updatedAt";
  from: string;
  through: string;
};

export function threadFilterInput(
  filter: ThreadFilter,
): Pick<FideT3ImportListThreadsInput, "query" | "date"> {
  const query = filter.query.trim();
  // Compute local midnight on the client, including days with a clock change.
  const end = filter.through ? new Date(filter.through + "T00:00:00") : null;
  if (end) end.setDate(end.getDate() + 1);
  return {
    ...(query ? { query } : {}),
    ...(filter.from || end
      ? {
          date: {
            field: filter.field,
            ...(filter.from ? { from: new Date(filter.from + "T00:00:00").getTime() } : {}),
            ...(end ? { before: end.getTime() } : {}),
          },
        }
      : {}),
  };
}

export function onlyMatchingThreads(page: FideT3ImportListThreadsResult): ThreadSelection {
  const matches = [...page.threads, ...(page.remainingMatches ?? [])];
  return { mode: "none", included: new Map(matches.map((t) => [t.sourceThreadId, t.status])) };
}

export function toggleThread(
  selection: ThreadSelection,
  thread: Pick<FideT3ImportThreadItem, "sourceThreadId" | "status">,
  checked: boolean,
  eligible: number,
): ThreadSelection {
  const { sourceThreadId: threadId, status } = thread;
  if (selection.mode === "all") {
    const excluded = new Map(selection.excluded);
    if (checked) excluded.delete(threadId);
    else excluded.set(threadId, status);
    return excluded.size >= eligible ? NO_THREADS : { mode: "all", excluded };
  }
  const included = new Map(selection.included);
  if (checked) included.set(threadId, status);
  else included.delete(threadId);
  return included.size >= eligible ? ALL_THREADS : { mode: "none", included };
}

// Picks that an option change made ineligible are dropped, so counts stay exact and no stale ID
// reaches the server. Content changes can move updated threads in or out without the client
// knowing which, so a project with a updated pick is cleared rather than guessed at.
export function reconcileSelections(
  selections: ProjectSelections,
  next: T3ImportThreadOptions,
  contentChanged: boolean,
): ProjectSelections {
  const reconciled = new Map<ProjectId, ThreadSelection>();
  for (const [projectId, selection] of selections) {
    const picked = selection.mode === "all" ? selection.excluded : selection.included;
    if (contentChanged && [...picked.values()].includes("updated")) {
      reconciled.set(projectId, NO_THREADS);
      continue;
    }
    const kept = new Map([...picked].filter(([, status]) => isEligibleStatus(status, next)));
    reconciled.set(
      projectId,
      kept.size === picked.size
        ? selection
        : selection.mode === "all"
          ? kept.size === 0
            ? ALL_THREADS
            : { mode: "all", excluded: kept }
          : kept.size === 0
            ? NO_THREADS
            : { mode: "none", included: kept },
    );
  }
  return reconciled;
}

export type ProjectSelections = ReadonlyMap<ProjectId, ThreadSelection>;

// Every eligible project starts fully selected so most users can review and import immediately.
export function threadSelectionFor(
  selections: ProjectSelections,
  projectId: ProjectId,
): ThreadSelection {
  return selections.get(projectId) ?? ALL_THREADS;
}

export function withProjectSelection(
  selections: ProjectSelections,
  projectId: ProjectId,
  selection: ThreadSelection,
): ProjectSelections {
  return new Map(selections).set(projectId, selection);
}

export function setAllProjects(projects: Projects, checked: boolean): ProjectSelections {
  return new Map(
    projects.map((p) => [p.sourceProjectId, checked ? ALL_THREADS : NO_THREADS] as const),
  );
}

export function projectSelectionInput(
  project: Pick<T3ImportProject, "sourceProjectId" | "revision" | "eligible">,
  selection: ThreadSelection,
): FideT3ImportProjectSelection | null {
  const count = selectedThreadCount(selection, project.eligible);
  if (count === 0) return null;
  const base = { sourceProjectId: project.sourceProjectId, revision: project.revision };
  if (selection.mode === "all") {
    const [first, ...rest] = selection.excluded.keys();
    return first === undefined ? base : { ...base, excludeThreadIds: [first, ...rest] };
  }
  const [first, ...rest] = selection.included.keys();
  return first === undefined ? null : { ...base, includeThreadIds: [first, ...rest] };
}

export interface ContentCategory {
  readonly key: keyof FideT3ImportContentOptions;
  readonly label: string;
}

export const CONTENT_CATEGORIES: ReadonlyArray<ContentCategory> = [
  { key: "attachments", label: "Attachments" },
  { key: "plans", label: "Plans and task lists" },
  { key: "toolHistory", label: "Tool history" },
  { key: "fileChanges", label: "File changes" },
];

export function contentCount(
  counts: FideT3ImportCounts | null | undefined,
  key: Exclude<keyof FideT3ImportCounts, "partial">,
) {
  if (!counts || (counts.partial && !counts[key])) return null;
  return counts[key].toLocaleString() + (counts.partial ? "+" : "");
}

// Ids the user unchecked; everything importable starts selected.
export interface SettingsExclusions {
  readonly providers: ReadonlySet<string>;
  readonly servers: ReadonlySet<string>;
}

export const NO_SETTINGS_EXCLUSIONS: SettingsExclusions = {
  providers: new Set(),
  servers: new Set(),
};

export function settingsSelection(
  settings: FideT3ImportSettingsPreview | null | undefined,
  excluded: SettingsExclusions,
): FideT3ImportSettingsSelection | undefined {
  if (!settings) return undefined;
  const providerIds = settings.providers
    .map((p) => p.id)
    .filter((id) => !excluded.providers.has(id));
  const serverIds = settings.servers.map((s) => s.id).filter((id) => !excluded.servers.has(id));
  return providerIds.length + serverIds.length > 0
    ? { revision: settings.revision, providerIds, serverIds }
    : undefined;
}

export function settingsCheckState(
  settings: FideT3ImportSettingsPreview,
  excluded: SettingsExclusions,
): CheckState {
  const total = settings.providers.length + settings.servers.length;
  const chosen = settingsSelection(settings, excluded);
  const count = chosen ? chosen.providerIds.length + chosen.serverIds.length : 0;
  return count === 0 ? "unchecked" : count >= total ? "checked" : "indeterminate";
}

export function setAllSettings(
  settings: FideT3ImportSettingsPreview,
  checked: boolean,
): SettingsExclusions {
  return checked
    ? NO_SETTINGS_EXCLUSIONS
    : {
        providers: new Set(settings.providers.map((p) => p.id)),
        servers: new Set(settings.servers.map((s) => s.id)),
      };
}

export function toggleExcluded(
  excluded: ReadonlySet<string>,
  id: string,
  checked: boolean,
): ReadonlySet<string> {
  const next = new Set(excluded);
  if (checked) next.delete(id);
  else next.add(id);
  return next;
}

export function settingsSummary(settings: FideT3ImportSettingsPreview): string {
  return [
    settings.providers.length > 0 && plural(settings.providers.length, "provider"),
    settings.servers.length > 0 && plural(settings.servers.length, "MCP server"),
    settings.skipped.length > 0 &&
      `${settings.skipped.length} ${settings.skipped.length === 1 ? "needs" : "need"} setup`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export type FolderRecovery = {
  readonly projectId: ProjectId | null;
  readonly selected: ReadonlySet<ThreadId>;
};
export type FolderRecoveries = ReadonlyMap<ProjectId, FolderRecovery>;

export function recoveryThreads(project: T3ImportProject, options: T3ImportThreadOptions) {
  return project.missingFolder?.threads.filter((t) => isEligibleStatus(t.status, options)) ?? [];
}

export function buildRunInput(options: {
  readonly recoveries?: FolderRecoveries;
  readonly projects: Projects;
  readonly selections: ProjectSelections;
  readonly content: FideT3ImportContentOptions;
  readonly threadOptions?: T3ImportThreadOptions | undefined;
  readonly t3Home?: string | undefined;
  readonly settings?: FideT3ImportSettingsSelection | undefined;
}): { readonly input: FideT3ImportRunInput | null; readonly count: number } {
  const { settings, t3Home } = options;
  let count = 0;
  const projects: FideT3ImportProjectSelection[] = [];
  for (const project of options.projects) {
    const { sourceProjectId, revision } = project;
    const threads = threadSelectionFor(options.selections, sourceProjectId);
    const chosen = projectSelectionInput(project, threads);
    const recovery = options.recoveries?.get(sourceProjectId);
    const [first, ...rest] = recoveryThreads(
      project,
      options.threadOptions ?? DEFAULT_T3_IMPORT_THREAD_OPTIONS,
    )
      .map((t) => t.sourceThreadId)
      .filter((id) => recovery?.selected.has(id));
    if (first && recovery) {
      if (!recovery.projectId) return { input: null, count: 0 };
      const threadIds = [first, ...rest] as const;
      const selection = chosen ?? { sourceProjectId, revision, includeThreadIds: threadIds };
      projects.push({
        ...selection,
        ...(chosen?.includeThreadIds
          ? { includeThreadIds: [...chosen.includeThreadIds, ...threadIds] as const }
          : {}),
        recovery: { projectId: recovery.projectId, threadIds },
      });
      count += threadIds.length;
    } else if (chosen) projects.push(chosen);
    count += selectedThreadCount(threads, project.eligible);
  }
  if (projects.length === 0 && !settings) {
    return { input: null, count };
  }
  return {
    count,
    input: {
      ...(t3Home ? { t3Home } : {}),
      projects,
      ...(projects.length > 0
        ? threadOptionsInput(
            options.threadOptions ?? DEFAULT_T3_IMPORT_THREAD_OPTIONS,
            options.content,
          )
        : {}),
      ...(settings ? { settings } : {}),
    },
  };
}

// The server sends the frozen queue once. Only materialize its suffix on interruption.
export function remainingSelection(
  queue: readonly FideT3ImportRemainingProject[],
  processed: number,
) {
  const remaining: FideT3ImportRemainingProject[] = [];
  for (const { sourceProjectId, threadIds } of queue) {
    if (processed >= threadIds.length) {
      processed -= threadIds.length;
      continue;
    }
    const [first, ...rest] = threadIds.slice(processed);
    if (first) remaining.push({ sourceProjectId, threadIds: [first, ...rest] });
    processed = 0;
  }
  return remaining;
}

export function resumeInput(
  input: FideT3ImportRunInput,
  remaining: ReadonlyArray<FideT3ImportRemainingProject> | null,
): FideT3ImportRunInput {
  if (remaining === null) return input;
  const { settings: _settings, projects, ...history } = input;
  const reviewed = new Map(projects.map((p) => [p.sourceProjectId, p]));
  return {
    ...history,
    projects: remaining.map(({ sourceProjectId, threadIds }) => {
      const project = reviewed.get(sourceProjectId);
      if (!project) throw new Error(`Unexpected project ${sourceProjectId}`);
      const remainingIds = new Set(threadIds);
      const [first, ...rest] =
        project.recovery?.threadIds.filter((id) => remainingIds.has(id)) ?? [];
      return {
        sourceProjectId,
        revision: project.revision,
        includeThreadIds: threadIds,
        ...(first && project.recovery
          ? {
              recovery: {
                projectId: project.recovery.projectId,
                threadIds: [first, ...rest] as const,
              },
            }
          : {}),
      };
    }),
    continuing: true,
  };
}

export function remainingThreadCount(result: Pick<FideT3ImportRunResult, "remainingThreads">) {
  return result.remainingThreads.reduce((sum, p) => sum + p.threadIds.length, 0);
}

export function importActionLabel(count: number, withSettings: boolean): string {
  if (count > 0) return `Import ${plural(count, "thread")}${withSettings ? " and settings" : ""}`;
  return withSettings ? "Import settings" : "Import";
}

export function importCounts(projects: Projects | FideT3ImportRunResult["projects"]) {
  const counts = {
    unreadable: 0,
    active: 0,
    unavailable: 0,
    ambiguous: 0,
    alreadyImported: 0,
    imported: 0,
    settled: 0,
    upToDate: 0,
  };
  for (const p of projects) {
    counts.unavailable += p.unavailable;
    counts.active += p.active;
    counts.ambiguous += p.ambiguous;
    counts.alreadyImported += p.alreadyImported;
    if ("unreadable" in p) counts.unreadable += p.unreadable;
    if ("settled" in p) counts.settled += p.settled;
    if ("imported" in p) counts.imported += p.imported;
    if ("upToDate" in p) counts.upToDate += p.upToDate;
  }
  return counts;
}

export function skippedSummary(counts: ReturnType<typeof importCounts>): string {
  return [
    counts.alreadyImported > 0 && `${counts.alreadyImported} up to date`,
    counts.active > 0 && `${counts.active} busy`,
    counts.unavailable > 0 && `${counts.unavailable} unavailable`,
    counts.unreadable > 0 && `${counts.unreadable} unreadable`,
    counts.ambiguous > 0 && `${counts.ambiguous} overlap`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function mergeImportRunResult(
  previous: FideT3ImportRunResult | null,
  next: FideT3ImportRunResult,
): FideT3ImportRunResult {
  if (!previous) return next;
  const nextById = new Map(next.projects.map((project) => [project.sourceProjectId, project]));
  const previousById = new Map(
    previous.projects.map((project) => [project.sourceProjectId, project]),
  );
  return {
    projects: [
      ...next.projects.map((project) => {
        const prior = previousById.get(project.sourceProjectId);
        if (!prior) return project;
        return {
          ...project,
          // Per-thread outcomes: each batch reports only the threads it attempted.
          imported: prior.imported + project.imported,
          settled: prior.settled + project.settled,
          upToDate: prior.upToDate + project.upToDate,
          unreadable: prior.unreadable + project.unreadable,
          // Keep the pre-run count; later batches also count threads imported earlier in this run.
          alreadyImported: prior.alreadyImported,
        };
      }),
      ...previous.projects.filter((project) => !nextById.has(project.sourceProjectId)),
    ],
    remainingThreads: next.remainingThreads,
    missingAttachments: [...previous.missingAttachments, ...next.missingAttachments],
    skippedSettings: [...previous.skippedSettings, ...next.skippedSettings],
    importedProviders: previous.importedProviders + next.importedProviders,
    importedServers: previous.importedServers + next.importedServers,
  };
}

// One line per kind of environment change, so a run that copied MCP servers never claims providers.
export function settingsResultLines(
  result: Pick<FideT3ImportRunResult, "importedProviders" | "importedServers">,
): ReadonlyArray<string> {
  return [
    result.importedProviders > 0 && `${plural(result.importedProviders, "provider")} imported`,
    result.importedServers > 0 && `${plural(result.importedServers, "MCP server")} imported`,
  ].filter((line): line is string => typeof line === "string");
}

export function importOutcome(result: FideT3ImportRunResult, selected: number) {
  const { imported, upToDate, unreadable } = importCounts(result.projects);
  const remaining = remainingThreadCount(result);
  // Project scan counts include threads the user never selected.
  const skipped = Math.max(0, selected - imported - upToDate - unreadable - remaining);
  const settings = settingsResultLines(result);
  const lines = [
    imported > 0 && plural(imported, "thread") + " imported",
    upToDate > 0 && plural(upToDate, "thread") + " already up to date",
    ...settings,
  ].filter((line): line is string => typeof line === "string");
  const needsReview =
    remaining > 0 ||
    unreadable > 0 ||
    skipped > 0 ||
    result.missingAttachments.length > 0 ||
    result.skippedSettings.length > 0;
  return { lines, remaining, unreadable, skipped, needsReview };
}

// The same file can be missing from several threads that share a title; list it once with a count.
export function groupMissingAttachments(
  items: FideT3ImportRunResult["missingAttachments"],
): ReadonlyArray<{ readonly text: string; readonly count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const text = `${item.threadTitle}: ${item.fileName}`;
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts].map(([text, count]) => ({ text, count }));
}

// A scan compares checkpoints, not histories, so only "New" is certain before importing.
export type T3ImportStatusLabel =
  | "New"
  | "Check updates"
  | "Check history"
  | "Deleted in Fide"
  | "Continued in Fide";

// `deleted` and `continued` are totals. `eligible` includes each category only while enabled.
export function projectStatusBadges(
  project: T3ImportProject,
  options: T3ImportThreadOptions,
): ReadonlyArray<T3ImportStatusLabel> {
  const unavailable = project.missingFolder?.threads ?? [];
  const deleted = options.includeDeleted
    ? project.deleted - unavailable.filter((t) => t.status === "deleted").length
    : 0;
  const continued = options.copyContinued
    ? project.continued - unavailable.filter((t) => t.status === "continued").length
    : 0;
  const fresh = project.eligible - project.updated - project.restorable - deleted - continued;
  const badges: T3ImportStatusLabel[] = [];
  if (fresh > 0) badges.push("New");
  if (project.updated > 0) badges.push("Check updates");
  if (project.restorable > 0) badges.push("Check history");
  if (deleted > 0) badges.push("Deleted in Fide");
  if (continued > 0) badges.push("Continued in Fide");
  return badges;
}

export const THREAD_STATUS_LABELS: Record<FideT3ImportThreadStatus, T3ImportStatusLabel> = {
  new: "New",
  updated: "Check updates",
  restorable: "Check history",
  deleted: "Deleted in Fide",
  continued: "Continued in Fide",
};

export function optInCounts(projects: Projects): {
  readonly deleted: number;
  readonly continued: number;
} {
  return projects.reduce(
    (sum, p) => ({ deleted: sum.deleted + p.deleted, continued: sum.continued + p.continued }),
    { deleted: 0, continued: 0 },
  );
}

// Upstream may preselect a project default when a custom instance is missing.
export function importedProviderBlock(
  historyOrigin: string | undefined,
  original: string | undefined,
  selected: string | null,
  explicitChoice: string | null,
) {
  if (
    historyOrigin !== "v1_import" ||
    !original ||
    !selected ||
    original === selected ||
    selected === explicitChoice
  )
    return null;
  return `Choose a provider before replying. This imported thread used ${original}.`;
}

export function isStaleImportScanError(message: string | null | undefined): boolean {
  if (!message) return false;
  return (
    message.includes("changed. Rescan") ||
    message.includes("changed. Review the import again") ||
    message.includes("Thread deleted. Review the import again")
  );
}

export function reviewedProjects(
  query: { isPending: boolean; isSuccess: boolean; data: FideT3ImportScanResult },
  error: string | null,
): Projects {
  return !query.isPending && query.isSuccess && !error ? (query.data?.projects ?? []) : [];
}

export function searchImportProjects(
  projects: Projects,
  index: NonNullable<FideT3ImportScanResult>["threadIndex"],
  search: string,
) {
  const query = search.trim().toLowerCase();
  const visible = projects.filter(
    (p) =>
      !query ||
      p.title.toLowerCase().includes(query) ||
      p.workspaceRoot.toLowerCase().includes(query),
  );
  const byId = new Map(projects.map((p) => [p.sourceProjectId, p]));
  const selections = new Map(setAllProjects(projects, false));
  for (const project of visible) {
    selections.set(project.sourceProjectId, ALL_THREADS);
    byId.delete(project.sourceProjectId);
  }
  const threads = (index ?? []).flatMap((thread) => {
    const project = byId.get(thread.sourceProjectId);
    return project && matchesT3ThreadText(thread, query) ? [{ ...thread, project }] : [];
  });
  const picks = new Map<ProjectId, Map<ThreadId, FideT3ImportThreadStatus>>();
  for (const thread of threads) {
    const { sourceProjectId: id } = thread;
    let included = picks.get(id);
    if (!included) {
      included = new Map();
      picks.set(id, included);
      selections.set(id, { mode: "none", included });
    }
    included.set(thread.sourceThreadId, thread.status);
  }
  return { visible, threads, selections };
}
