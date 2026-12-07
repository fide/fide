import {
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  type EnvironmentId,
  type FideClientProjectEntry,
  type ModelSelection,
  type ProjectId,
  type RuntimeMode,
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

export const A2A_TITLE_MAX_LENGTH = 200;
export const A2A_DESCRIPTION_MAX_LENGTH = 2000;

/** True when all required Configure fields have valid values so Save & continue can run. */
export function isClientConfigReady(
  draft: ClientConfigDraft,
  options?: { readonly hasProjectDefaultModel?: boolean },
): boolean {
  if (draft.runtimeMode === null) return false;
  if (options?.hasProjectDefaultModel === false && draft.modelSelection === undefined) {
    return false;
  }
  const turnLimit = Number(draft.turnLimitSeconds);
  if (
    draft.turnLimitSeconds.trim() === "" ||
    !Number.isInteger(turnLimit) ||
    turnLimit < FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS ||
    turnLimit > FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS
  ) {
    return false;
  }
  if (draft.surface === "a2a") {
    const title = draft.a2aTitle.trim();
    if (title === "" || title.length > A2A_TITLE_MAX_LENGTH) return false;
    const description = draft.a2aDescription.trim();
    if (description === "" || description.length > A2A_DESCRIPTION_MAX_LENGTH) return false;
  }
  return true;
}

/** True when the Configure step draft differs from the server's saved project entry. */
export function isClientConfigDirty(
  entry: FideClientProjectEntry | undefined,
  draft: ClientConfigDraft,
): boolean {
  if (draft.surface === "a2a") {
    if (entry === undefined || !entry.enabled || entry.a2a === undefined) return true;
    return (
      draft.runtimeMode !== entry.runtimeMode ||
      Number(draft.turnLimitSeconds) !== entry.turnLimitSeconds ||
      !optionalModelSelectionsEqual(draft.modelSelection, entry.modelSelection) ||
      draft.a2aTitle.trim() !== entry.a2a.title ||
      draft.a2aDescription.trim() !== entry.a2a.description
    );
  }

  if (entry === undefined || !entry.enabled) return true;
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
