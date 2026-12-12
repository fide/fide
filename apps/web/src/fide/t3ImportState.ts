import type {
  FideT3ImportScanResult,
  FideT3ImportRunResult,
  ProjectId,
  FideT3ImportRunInput,
} from "@t3tools/contracts";

type Projects = NonNullable<FideT3ImportScanResult>["projects"];

export function groupNames(groups: Projects[number]["groups"]) {
  const names = [...new Set(groups.map((group) => group.name))];
  const limit = 3;
  const shown = names.slice(0, limit).join(", ");
  return names.length > limit ? `${shown} +${names.length - limit} more` : shown;
}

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

export function selection(
  projects: Projects,
  selected: ReadonlySet<ProjectId>,
  canEnable: boolean,
  enable: boolean,
  t3Home?: string,
) {
  const included = projects.filter((p) => p.eligible > 0 && selected.has(p.sourceProjectId));
  const [first, ...rest] = included.map(({ sourceProjectId, revision }) => ({
    sourceProjectId,
    revision,
  }));
  const offerGroups = canEnable && included.some((p) => p.groups.length > 0);
  const input: FideT3ImportRunInput | null =
    first === undefined
      ? null
      : {
          ...(t3Home ? { t3Home } : {}),
          projects: [first, ...rest],
          ...(offerGroups && enable ? { enableThreadGroups: true } : {}),
        };
  return { input, offerGroups, count: included.reduce((sum, p) => sum + p.eligible, 0) };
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
  };
  for (const p of projects) {
    counts.unavailable += p.unavailable;
    counts.active += p.active;
    counts.ambiguous += p.ambiguous;
    counts.alreadyImported += p.alreadyImported;
    if ("unreadable" in p) counts.unreadable += p.unreadable;
    if ("settled" in p) counts.settled += p.settled;
    if ("imported" in p) counts.imported += p.imported;
  }
  return counts;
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

export function reviewedProjects(
  query: { isPending: boolean; isSuccess: boolean; data: FideT3ImportScanResult },
  error: string | null,
): Projects {
  return !query.isPending && query.isSuccess && !error ? (query.data?.projects ?? []) : [];
}
