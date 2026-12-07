import type {
  EnvironmentId,
  FideClientProjectEntry,
  ModelSelection,
  ProjectId,
  RuntimeMode,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";

export type UseInAnotherAppMethod = "mcp" | "a2a" | "sdk";

export interface ClientProjectTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
}

interface ProjectLike {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly isScratch?: boolean | undefined;
}

interface EnvironmentLike {
  readonly environmentId: EnvironmentId;
}

/** Non-scratch projects of one environment, sorted by title. */
export function selectClientProjects(
  projects: ReadonlyArray<ProjectLike>,
  environmentId: EnvironmentId,
): ReadonlyArray<ClientProjectTarget> {
  return projects
    .filter((project) => project.isScratch !== true && project.environmentId === environmentId)
    .map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
      title: project.title,
    }))
    .toSorted((a, b) => a.title.localeCompare(b.title));
}

/**
 * Picks the active environment for Step 1: explicit user pick first, then the filtered/requested
 * environment when present, then the lone candidate when only one environment exists.
 */
export function resolveSelectedEnvironmentId(
  candidates: ReadonlyArray<EnvironmentLike>,
  picked: EnvironmentId | null,
  requested: EnvironmentId | null,
): EnvironmentId | null {
  if (picked !== null && candidates.some((candidate) => candidate.environmentId === picked)) {
    return picked;
  }
  if (requested !== null && candidates.some((candidate) => candidate.environmentId === requested)) {
    return requested;
  }
  return candidates.length === 1 ? candidates[0]!.environmentId : null;
}

/**
 * Picks the active project on the selected environment: explicit user pick first, then the
 * requested project (when it lives on this environment), then the lone project when only one exists.
 */
export function resolveSelectedProjectId(
  projects: ReadonlyArray<ClientProjectTarget>,
  picked: ProjectId | null,
  requested: ProjectId | null,
): ProjectId | null {
  if (picked !== null && projects.some((project) => project.projectId === picked)) {
    return picked;
  }
  if (requested !== null && projects.some((project) => project.projectId === requested)) {
    return requested;
  }
  return projects.length === 1 ? projects[0]!.projectId : null;
}

export function normalizeAllowedOrigins(text: string): ReadonlyArray<string> {
  return text
    .split(/[\n,]+/)
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
}

export interface ClientConfigDraft {
  readonly surface: "sdk" | "a2a";
  readonly enabled: boolean;
  readonly a2aEnabled: boolean;
  readonly runtimeMode: RuntimeMode | null;
  readonly turnLimitSeconds: string;
  readonly modelSelection: ModelSelection | undefined;
  readonly allowedOriginsText: string;
  readonly a2aTitle: string;
  readonly a2aDescription: string;
}

function optionalModelSelectionsEqual(
  left: ModelSelection | undefined,
  right: ModelSelection | undefined,
): boolean {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return modelSelectionsEqual(left, right);
}

/** True when the Configure step draft differs from the server's saved project entry. */
export function isClientConfigDirty(
  entry: FideClientProjectEntry | undefined,
  draft: ClientConfigDraft,
): boolean {
  if (draft.surface === "a2a") {
    const savedA2aOn = entry?.enabled === true && entry.a2a !== undefined;
    if (draft.a2aEnabled !== savedA2aOn) return true;
    if (!draft.a2aEnabled) return false;
    if (entry === undefined || entry.a2a === undefined) return true;
    return (
      draft.runtimeMode !== entry.runtimeMode ||
      Number(draft.turnLimitSeconds) !== entry.turnLimitSeconds ||
      !optionalModelSelectionsEqual(draft.modelSelection, entry.modelSelection) ||
      draft.a2aTitle.trim() !== entry.a2a.title ||
      draft.a2aDescription.trim() !== entry.a2a.description
    );
  }

  const savedSdkOn = entry?.enabled === true;
  if (draft.enabled !== savedSdkOn) return true;
  if (!draft.enabled && entry === undefined) return false;
  if (entry === undefined) return true;
  const nextOrigins = normalizeAllowedOrigins(draft.allowedOriginsText);
  const originsChanged =
    nextOrigins.length !== entry.allowedOrigins.length ||
    nextOrigins.some((origin, index) => origin !== entry.allowedOrigins[index]);
  return (
    draft.runtimeMode !== entry.runtimeMode ||
    Number(draft.turnLimitSeconds) !== entry.turnLimitSeconds ||
    !optionalModelSelectionsEqual(draft.modelSelection, entry.modelSelection) ||
    originsChanged
  );
}
