import {
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  keyScopeIncludesProject,
  type AuthMcpClientAccess,
  type EnvironmentId,
  type FideClientThreadVisibility,
  type FideCreateEnvironmentApiKeyInput,
  type FideCreateEnvironmentApiKeyScope,
  type FideEnvironmentApiKey,
  type FideExternalProtocol,
  type FideProjectA2ACard,
  type FideUpdateEnvironmentApiKeyInput,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";

export type UseInAnotherAppMethod = "mcp" | "a2a" | "sdk";
export type SdkProjectScopeMode = "all" | "selected";

export interface ResolvedSdkScope {
  readonly targets: ReadonlyArray<ClientProjectTarget>;
  readonly keyScope: FideCreateEnvironmentApiKeyScope | null;
  readonly selectedProjectIds: ReadonlyArray<ProjectId>;
}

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

/**
 * Resolves the target projects and API key scope for a Client SDK wizard run.
 * "all" covers every project in the environment with an environment-wide key;
 * "selected" covers the explicitly chosen subset (defaulting to the requested or lone project).
 */
export function resolveSdkTargets(
  projects: ReadonlyArray<ClientProjectTarget>,
  scopeMode: SdkProjectScopeMode,
  pickedProjectIds: ReadonlyArray<ProjectId> | null,
  requestedProjectId: ProjectId | null,
): ResolvedSdkScope {
  const validIds = new Set(projects.map((project) => project.projectId));
  const selectedProjectIds: ReadonlyArray<ProjectId> =
    pickedProjectIds !== null
      ? pickedProjectIds.filter((projectId) => validIds.has(projectId))
      : requestedProjectId !== null && validIds.has(requestedProjectId)
        ? [requestedProjectId]
        : projects.length === 1
          ? [projects[0]!.projectId]
          : [];

  if (scopeMode === "all") {
    return {
      targets: projects,
      keyScope: projects.length > 0 ? { kind: "environment" } : null,
      selectedProjectIds,
    };
  }

  const selectedSet = new Set(selectedProjectIds);
  const targets = projects.filter((project) => selectedSet.has(project.projectId));
  return {
    targets,
    keyScope:
      targets.length > 0
        ? { kind: "projects", projectIds: targets.map((project) => project.projectId) }
        : null,
    selectedProjectIds,
  };
}

export function normalizeAllowedOrigins(text: string): ReadonlyArray<string> {
  return text
    .split(/[\n,]+/)
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
}

export const PROTOCOL_LABELS: Record<FideExternalProtocol, string> = {
  mcp: "MCP",
  sdk: "Client SDK",
  a2a: "A2A",
};

export const ACCESS_LEVEL_LABELS: Record<AuthMcpClientAccess, string> = {
  "read-only": "Read only",
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

export const THREAD_VISIBILITY_LABELS: Record<FideClientThreadVisibility, string> = {
  "own-threads": "Own threads",
  "all-threads": "All threads",
};

/** The turn limit in seconds, or `null` when the text is not a whole number in the allowed range. */
export function parseTurnLimitSeconds(text: string): number | null {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isInteger(value) &&
    value >= FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS &&
    value <= FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS
    ? value
    : null;
}

export const TURN_LIMIT_RANGE_TEXT = `${FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}–${FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS} seconds`;

/** Everything an operator sets on an Environment API key, in the form's own (string/array) shapes. */
export interface KeyDraft {
  readonly name: string;
  readonly enabled: boolean;
  readonly protocols: ReadonlyArray<FideExternalProtocol>;
  readonly scopeMode: "environment" | "projects";
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly accessLevel: AuthMcpClientAccess;
  readonly threadVisibility: FideClientThreadVisibility;
  readonly turnLimitSeconds: string;
  readonly allowedOriginsText: string;
  readonly modelSelection: ModelSelection | undefined;
}

export function newKeyDraft(projectIds: ReadonlyArray<ProjectId>): KeyDraft {
  return {
    name: "",
    enabled: true,
    protocols: ["mcp"],
    scopeMode: "projects",
    projectIds,
    accessLevel: "auto",
    threadVisibility: "own-threads",
    turnLimitSeconds: String(FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS),
    allowedOriginsText: "",
    modelSelection: undefined,
  };
}

export function keyDraftFromKey(key: FideEnvironmentApiKey): KeyDraft {
  return {
    name: key.name,
    enabled: key.enabled,
    protocols: key.protocols,
    scopeMode: key.scope.kind,
    projectIds: key.scope.kind === "projects" ? key.scope.projectIds : [],
    accessLevel: key.accessLevel,
    threadVisibility: key.threadVisibility,
    turnLimitSeconds: String(key.turnLimitSeconds),
    allowedOriginsText: key.allowedOrigins.join("\n"),
    modelSelection: key.modelSelection,
  };
}

/** The create/update payload for a draft, or the reason it cannot be saved yet. */
export function keyDraftSettings(
  draft: KeyDraft,
): { readonly settings: FideCreateEnvironmentApiKeyInput } | { readonly error: string } {
  const name = draft.name.trim();
  if (name === "") return { error: "Enter a key name." };
  if (draft.protocols.length === 0) return { error: "Choose at least one protocol." };
  if (draft.scopeMode === "projects" && draft.projectIds.length === 0) {
    return { error: "Select at least one project, or switch Projects to All projects." };
  }
  const turnLimitSeconds = parseTurnLimitSeconds(draft.turnLimitSeconds);
  if (turnLimitSeconds === null) {
    return { error: `Turn limit must be a whole number of ${TURN_LIMIT_RANGE_TEXT}.` };
  }
  return {
    settings: {
      name,
      enabled: draft.enabled,
      scope:
        draft.scopeMode === "environment"
          ? { kind: "environment" }
          : { kind: "projects", projectIds: [...draft.projectIds] },
      threadVisibility: draft.threadVisibility,
      accessLevel: draft.accessLevel,
      protocols: [...draft.protocols],
      turnLimitSeconds,
      allowedOrigins: [...normalizeAllowedOrigins(draft.allowedOriginsText)],
      ...(draft.modelSelection === undefined ? {} : { modelSelection: draft.modelSelection }),
    },
  };
}

/** `fide.environmentApiKey.update` takes a key's whole settings; this restates them with one change. */
export function keyUpdateInput(
  key: FideEnvironmentApiKey,
  patch: { readonly enabled: boolean },
): FideUpdateEnvironmentApiKeyInput {
  return {
    keyId: key.id,
    name: key.name,
    enabled: patch.enabled,
    scope: key.scope,
    threadVisibility: key.threadVisibility,
    accessLevel: key.accessLevel,
    protocols: key.protocols,
    turnLimitSeconds: key.turnLimitSeconds,
    allowedOrigins: key.allowedOrigins,
    ...(key.modelSelection === undefined ? {} : { modelSelection: key.modelSelection }),
  };
}

const ACCESS_LEVEL_RANK: Record<AuthMcpClientAccess, number> = {
  "read-only": 0,
  "approval-required": 1,
  "auto-accept-edits": 2,
  auto: 3,
  "full-access": 4,
};

/** Fields whose narrowing will disconnect active streams using `key` (mirrors server `accessReduced`). */
export function changedKeyAccessFields(key: FideEnvironmentApiKey, draft: KeyDraft): string[] {
  const scopeReduced =
    draft.scopeMode !== "environment" &&
    (key.scope.kind === "environment" ||
      key.scope.projectIds.some((id) => !draft.projectIds.includes(id)));
  const protocolsReduced = key.protocols.some((protocol) => !draft.protocols.includes(protocol));
  const nextOrigins = normalizeAllowedOrigins(draft.allowedOriginsText);
  const originsReduced = key.allowedOrigins.some((origin) => !nextOrigins.includes(origin));
  const accessReduced = ACCESS_LEVEL_RANK[draft.accessLevel] < ACCESS_LEVEL_RANK[key.accessLevel];
  const visibilityReduced =
    key.threadVisibility === "all-threads" && draft.threadVisibility === "own-threads";

  const fields: string[] = [];
  if (scopeReduced) fields.push("projects");
  if (accessReduced) fields.push("permissions");
  if (visibilityReduced) fields.push("thread visibility");
  if (protocolsReduced) fields.push("protocols");
  if (originsReduced) fields.push("allowed origins");
  return fields;
}

/** True when `key` can authenticate a request against every one of `projectIds` under `scope`. */
export function keyCoversScope(
  key: FideEnvironmentApiKey,
  scope: FideCreateEnvironmentApiKeyScope,
  projectIds: ReadonlyArray<ProjectId>,
): boolean {
  // An all-projects setup needs an environment-wide key so projects added later are covered too.
  return scope.kind === "environment"
    ? key.scope.kind === "environment"
    : projectIds.every((projectId) => keyScopeIncludesProject(key.scope, projectId));
}

export interface SdkKeySetupDraft {
  readonly name: string;
  readonly accessLevel: AuthMcpClientAccess | null;
  readonly turnLimitSeconds: string;
  readonly modelSelection: ModelSelection | undefined;
}

/** True when the Client SDK wizard has every required value to create its key. */
export function isSdkKeySetupReady(
  draft: SdkKeySetupDraft,
  options: { readonly hasProjectDefaultModel: boolean },
): boolean {
  return (
    draft.name.trim() !== "" &&
    draft.accessLevel !== null &&
    parseTurnLimitSeconds(draft.turnLimitSeconds) !== null &&
    (options.hasProjectDefaultModel || draft.modelSelection !== undefined)
  );
}

export const A2A_TITLE_MAX_LENGTH = 200;
export const A2A_DESCRIPTION_MAX_LENGTH = 2000;

export interface A2ACardDraft {
  readonly title: string;
  readonly description: string;
  readonly requireAuthForCard: boolean;
}

/** True when the Agent Card has a name and description within A2A's limits. */
export function isA2ACardDraftReady(draft: A2ACardDraft): boolean {
  const title = draft.title.trim();
  const description = draft.description.trim();
  return (
    title !== "" &&
    title.length <= A2A_TITLE_MAX_LENGTH &&
    description !== "" &&
    description.length <= A2A_DESCRIPTION_MAX_LENGTH
  );
}

/** True when the draft differs from the saved card, or the card is not yet published. */
export function isA2ACardDraftDirty(
  saved: FideProjectA2ACard | undefined,
  draft: A2ACardDraft,
): boolean {
  return (
    saved === undefined ||
    !saved.enabled ||
    draft.title.trim() !== saved.title ||
    draft.description.trim() !== saved.description ||
    draft.requireAuthForCard !== saved.requireAuthForCard
  );
}
