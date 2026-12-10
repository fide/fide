import {
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  type AuthMcpClientAccess,
  type EnvironmentId,
  type FideClientThreadVisibility,
  type FideCreateEnvironmentApiKeyInput,
  type FideEnvironmentApiKey,
  type FideExternalProtocol,
  type FideUpdateEnvironmentApiKeyInput,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
} from "@t3tools/contracts";

import type { FideProviderEligibilityState } from "../providerEligibility";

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

const KEY_PROVIDER_BLOCKED_FALLBACK =
  "This provider is not usage-billed, so Environment API keys cannot run turns on it.";

/**
 * Why an Environment API key cannot run turns on a provider instance, from commercial-only
 * eligibility, or `null` when it can. Until eligibility loads this is `null`: the server still
 * rejects the turn, and guessing would disable every model.
 */
export function keyProviderBlockMessage(
  state: FideProviderEligibilityState,
  instanceId: ProviderInstanceId,
): string | null {
  if (state.status !== "loaded") return null;
  const entry = state.result.providers.find((provider) => provider.instanceId === instanceId);
  if (entry === undefined || entry.allowed) return null;
  return entry.message ?? KEY_PROVIDER_BLOCKED_FALLBACK;
}

/** True only once eligibility has loaded and no enabled provider instance can run key turns. */
export function hasNoKeyEligibleProviders(state: FideProviderEligibilityState): boolean {
  return state.status === "loaded" && state.result.providers.every((provider) => !provider.allowed);
}

/** Warning for a saved or chosen model override whose provider cannot run key turns. */
export function keyModelOverrideWarning(
  state: FideProviderEligibilityState,
  override: ModelSelection | undefined,
): string | null {
  if (override === undefined) return null;
  const message = keyProviderBlockMessage(state, override.instanceId);
  return message === null
    ? null
    : `${message} Turns this key starts fail until you choose a usage-billed model or clear the override.`;
}

export interface ProjectDefaultModel {
  readonly title: string;
  readonly selection: ModelSelection | null;
}

const listFormat = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

/**
 * Warning naming every in-scope project whose default model cannot run key turns, which matters
 * only while the key has no model override of its own.
 */
export function blockedProjectDefaultsWarning(
  state: FideProviderEligibilityState,
  override: ModelSelection | undefined,
  projects: ReadonlyArray<ProjectDefaultModel>,
): string | null {
  if (override !== undefined) return null;
  const titles = projects
    .filter(
      (project) =>
        project.selection !== null &&
        keyProviderBlockMessage(state, project.selection.instanceId) !== null,
    )
    .map((project) => project.title);
  if (titles.length === 0) return null;
  const subject =
    titles.length === 1
      ? `The default model of ${titles[0]} uses`
      : `The default models of ${listFormat.format(titles)} use`;
  return `${subject} a provider that is not usage-billed. Turns this key starts there fail until you choose a usage-billed model override or change the project default.`;
}
