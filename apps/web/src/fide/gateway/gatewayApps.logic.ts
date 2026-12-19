import { msg, mSource } from "gt-react";
import type { GatewayError } from "./gatewayClient";
import {
  AUDIENCE_GROUP_MAX_COUNT,
  type GatewayAccountScope,
  type GatewayApp,
  type GatewayAppAccess,
  type GatewayAppAudience,
  type GatewayCatalogEntry,
  type GatewayGroup,
  type GatewayGroupMember,
  type GatewayProviderDefinition,
  type GatewayResourceApp,
  type GatewayResourceDirectory,
} from "./gatewaySchemas";

type GatewayAppAudienceKind = GatewayAppAudience["kind"];

export const GATEWAY_APP_AUDIENCE_OPTIONS: readonly {
  readonly kind: GatewayAppAudienceKind;
  readonly label: string;
}[] = [
  { kind: "private", label: msg("Only you") },
  { kind: "everyone", label: msg("Everyone") },
  { kind: "groups", label: msg("Selected groups") },
];

interface GatewayAppGroupRef {
  readonly id: string;
  readonly name: string;
}

interface GatewayAppMemberRef {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
}

interface AppAudienceDisplayContext {
  readonly creatorUserId?: string | null;
  readonly currentUserId?: string | null;
  readonly members?: readonly GatewayAppMemberRef[];
}

/** The groups this user can see; `canManage` is true for owners and admins, who see every group. */
interface GatewayAppGroupsView {
  readonly groups: readonly GatewayAppGroupRef[];
  readonly canManage: boolean;
}

type GatewayAppAudienceResult =
  | { readonly ok: true; readonly audience: GatewayAppAudience }
  | { readonly ok: false; readonly message: string };

export interface GatewayAppAudienceSaveFailure {
  readonly message: string;
  /** The cached access or groups are stale: reload them and rebuild an open group draft. */
  readonly refresh: boolean;
}

type GatewayAppStatusTone = "success" | "warning" | "neutral";

export interface GatewayAppStatus {
  readonly label: string;
  readonly tone: GatewayAppStatusTone;
  readonly active: boolean;
  readonly activatableVersion: string | null;
}

interface GatewayAppRequirementItem {
  readonly requirement: string;
  readonly scope: GatewayAccountScope;
  readonly providerId: string;
  readonly providerName: string;
  readonly cardinality: "one" | "many";
}

interface GatewayAppAccountNeed extends GatewayAppRequirementItem {
  readonly definition: GatewayProviderDefinition;
}

type McpImportValidationResult =
  | { readonly ok: true; readonly name: string; readonly url: string }
  | { readonly ok: false; readonly field: "name" | "url"; readonly message: string };

export function formatGatewayErrorSummary(error: GatewayError): string {
  if (error.kind === "api_error" && error.description) {
    return error.title ? `${error.title}: ${error.description}` : error.description;
  }
  return error.message;
}

export function resolveAppCreatorName(
  creatorUserId: string | null | undefined,
  members: readonly GatewayAppMemberRef[] | undefined,
): string | null {
  if (!creatorUserId || !members) return null;
  const member = members.find((item) => item.userId === creatorUserId);
  if (!member) return null;
  const name = member.name.trim();
  if (name.length > 0) return name;
  const email = member.email.trim();
  return email.length > 0 ? email : null;
}

function privateAudienceLabel(
  context?: AppAudienceDisplayContext,
  resolve: typeof mSource = mSource,
): string {
  if (!context || context.creatorUserId === undefined) return resolve(msg("Only you"));
  if (context.creatorUserId === null) return resolve(msg("Only creator"));
  if (context.currentUserId && context.creatorUserId === context.currentUserId) {
    return resolve(msg("Only you"));
  }
  const creatorName = resolveAppCreatorName(context.creatorUserId, context.members);
  if (creatorName !== null) return resolve(msg`Only ${{ creatorName }}`);
  if (context.currentUserId) return resolve(msg("Only creator"));
  return resolve(msg("Only you"));
}

export function audienceKindLabel(
  kind: GatewayAppAudienceKind,
  context?: AppAudienceDisplayContext,
  resolve: typeof mSource = mSource,
): string {
  switch (kind) {
    case "private":
      return privateAudienceLabel(context, resolve);
    case "everyone":
      return resolve(msg("Everyone"));
    case "groups":
      return resolve(msg("Selected groups"));
  }
}

export function parseAudienceKind(value: string): GatewayAppAudienceKind | null {
  return GATEWAY_APP_AUDIENCE_OPTIONS.find((option) => option.kind === value)?.kind ?? null;
}

/**
 * Describes who can use an app. Group ids this user cannot see (members only see groups they
 * belong to) are counted rather than named.
 */
export function describeAppAudience(
  audience: GatewayAppAudience,
  groups: readonly GatewayAppGroupRef[],
  context?: AppAudienceDisplayContext,
  resolve: typeof mSource = mSource,
): string {
  switch (audience.kind) {
    case "private":
      return privateAudienceLabel(context, resolve);
    case "everyone":
      return resolve(msg("Everyone"));
    case "groups": {
      const namesById = new Map(groups.map((group) => [group.id, group.name]));
      const known = audience.groups.flatMap((id) => namesById.get(id) ?? []);
      const hidden = audience.groups.length - known.length;
      if (audience.groups.length === 0) return resolve(msg("No groups"));
      if (known.length === 0) {
        return hidden === 1 ? "1 group" : `${hidden} groups`;
      }
      const hiddenLabel =
        hidden === 0 ? "" : hidden === 1 ? " and 1 other group" : ` and ${hidden} other groups`;
      return resolve(msg`Groups: ${{ value1: known.join(", ") }}${{ hiddenLabel }}`);
    }
  }
}

/**
 * Warns when saving a `groups` audience would remove access for the current user or the app's
 * creator (who gets no automatic exception under a group audience). Returns null when membership
 * cannot be checked completely (for example when a hidden group is selected).
 */
export function describeGroupAccessLossWarning(
  input: {
    readonly selectedGroupIds: readonly string[];
    readonly groups: readonly Pick<GatewayGroup, "id" | "memberIds">[];
    readonly members: readonly Pick<GatewayGroupMember, "id" | "userId" | "name" | "email">[];
    readonly creatorUserId: string | null;
    readonly currentUserId: string | null;
    readonly baseAudience: GatewayAppAudience;
    readonly baseCanUse: boolean;
  },
  resolve: typeof mSource = mSource,
): string | null {
  if (input.selectedGroupIds.length === 0) return null;
  const groupsById = new Map(input.groups.map((group) => [group.id, group] as const));
  const coveredMemberIds = new Set<string>();
  for (const id of input.selectedGroupIds) {
    const group = groupsById.get(id);
    if (group === undefined) return null;
    for (const memberId of group.memberIds) {
      coveredMemberIds.add(memberId);
    }
  }

  const memberByUserId = new Map(input.members.map((member) => [member.userId, member] as const));
  const currentMember = input.currentUserId ? memberByUserId.get(input.currentUserId) : undefined;
  const losesSelfAccess =
    input.baseCanUse && currentMember !== undefined && !coveredMemberIds.has(currentMember.id);

  let losesCreatorAccess = false;
  let creatorName: string | null = null;
  if (input.creatorUserId && input.creatorUserId !== input.currentUserId) {
    const creatorMember = memberByUserId.get(input.creatorUserId);
    if (creatorMember !== undefined && !coveredMemberIds.has(creatorMember.id)) {
      const creatorHadAccess =
        input.baseAudience.kind === "private" ||
        input.baseAudience.kind === "everyone" ||
        input.baseAudience.groups.some((groupId) =>
          groupsById.get(groupId)?.memberIds.includes(creatorMember.id),
        );
      if (creatorHadAccess) {
        losesCreatorAccess = true;
        creatorName =
          creatorMember.name.trim() || creatorMember.email.trim() || "The app's creator";
      }
    }
  }

  if (losesSelfAccess && losesCreatorAccess && creatorName !== null) {
    return resolve(
      msg`You and ${{ creatorName }} are not in the selected groups and will lose access to this app.`,
    );
  }
  if (losesSelfAccess) {
    return resolve(msg("You are not in the selected groups and will lose access to this app."));
  }
  if (losesCreatorAccess && creatorName !== null) {
    return `${creatorName} (the app's creator) is not in the selected groups and will lose access to this app.`;
  }
  return null;
}

export function audienceGroupIds(audience: GatewayAppAudience): readonly string[] {
  return audience.kind === "groups" ? audience.groups : [];
}

/**
 * Reapplies the groups the user added and removed since `base` onto the latest saved audience, so
 * groups another manager added meanwhile (including ones this user cannot see) are kept. When the
 * latest audience is not a group audience, the user's whole selection stands.
 */
export function rebaseGroupSelection(input: {
  readonly base: readonly string[];
  readonly selected: readonly string[];
  readonly latest: GatewayAppAudience;
}): readonly string[] {
  if (input.latest.kind !== "groups") return [...new Set(input.selected)];
  const base = new Set(input.base);
  const selected = new Set(input.selected);
  const kept = input.latest.groups.filter((id) => selected.has(id) || !base.has(id));
  const added = [...selected].filter((id) => !base.has(id));
  return [...new Set([...kept, ...added])];
}

export interface GroupSelectionReview {
  /** Selected groups that no longer exist or that the user left; saving them is refused. */
  readonly unavailable: readonly string[];
  /**
   * Groups the app is shared with that this member is not in. The gateway refuses a member's group
   * audience that names them, so only an owner or admin can change it.
   */
  readonly hidden: readonly string[];
}

/**
 * Sorts selected groups the user cannot see. Owners and admins see every group, so for them an
 * unseen group no longer exists. A member sees only their own groups, so an unseen group that the
 * app is shared with is another group, and any other unseen group is gone or was left.
 */
export function reviewGroupSelection(input: {
  readonly selected: readonly string[];
  readonly groups: readonly GatewayAppGroupRef[];
  readonly saved: GatewayAppAudience;
  readonly seesAllGroups: boolean;
}): GroupSelectionReview {
  const visible = new Set(input.groups.map((group) => group.id));
  const saved = new Set(audienceGroupIds(input.saved));
  const unseen = input.selected.filter((id) => !visible.has(id));
  const isHidden = (id: string) => !input.seesAllGroups && saved.has(id);
  return {
    unavailable: unseen.filter((id) => !isHidden(id)),
    hidden: unseen.filter(isHidden),
  };
}

/** An open "Selected groups" draft for one app. */
export interface GroupEditorState {
  readonly appId: string;
  /**
   * The access snapshot this draft edits. A background refresh leaves it alone, so a save based on
   * an older revision is refused rather than overwriting changes the user has not seen, and the
   * selection is classified against the same snapshot the save is checked against.
   */
  readonly baseRevision: string;
  readonly baseAudience: GatewayAppAudience;
  readonly selected: readonly string[];
  readonly error: string | null;
}

export function startGroupEditor(
  appId: string,
  access: Pick<GatewayAppAccess, "revision" | "audience">,
  selected: readonly string[],
): GroupEditorState {
  return {
    appId,
    baseRevision: access.revision,
    baseAudience: access.audience,
    selected,
    error: null,
  };
}

/**
 * Classifies a draft's selection against the draft's own access snapshot, never a separately
 * cached one: a cache holding an older revision would miss a group shared since then and offer to
 * remove it as unavailable.
 */
export function reviewGroupEditor(
  editor: GroupEditorState,
  groups: GatewayAppGroupsView,
): GroupSelectionReview {
  return reviewGroupSelection({
    selected: editor.selected,
    groups: groups.groups,
    saved: editor.baseAudience,
    seesAllGroups: groups.canManage,
  });
}

/**
 * Rebuilds a refused draft on freshly read access and groups: the user's own additions and
 * removals are reapplied, groups that are gone are dropped, and the draft adopts that access as its
 * snapshot so the next save is checked against what the user now sees. `message` is null when
 * nothing changed and the gateway's own message should stand.
 */
export function rebuildGroupEditor(
  editor: GroupEditorState,
  latest: Pick<GatewayAppAccess, "revision" | "audience">,
  groups: GatewayAppGroupsView,
): { readonly editor: GroupEditorState; readonly message: string | null } {
  const rebased = startGroupEditor(
    editor.appId,
    latest,
    rebaseGroupSelection({
      base: audienceGroupIds(editor.baseAudience),
      selected: editor.selected,
      latest: latest.audience,
    }),
  );
  const unavailable = new Set(reviewGroupEditor(rebased, groups).unavailable);
  return {
    editor: { ...rebased, selected: rebased.selected.filter((id) => !unavailable.has(id)) },
    message: describeGroupDraftRecovery({
      accessChanged: latest.revision !== editor.baseRevision,
      removed: unavailable.size,
    }),
  };
}

/**
 * Explains a group draft rebuilt after a refused save, or null when nothing in it changed and the
 * gateway's own message should stand.
 */
export function describeGroupDraftRecovery(input: {
  readonly accessChanged: boolean;
  readonly removed: number;
}): string | null {
  const parts: string[] = [];
  if (input.accessChanged) {
    parts.push(
      "Access for this app changed while you were editing. Your edits were applied to the current access.",
    );
  }
  if (input.removed > 0) {
    parts.push(
      input.removed === 1
        ? "1 selected group no longer exists or you are no longer in it, so it was removed from your selection."
        : `${input.removed} selected groups no longer exist or you are no longer in them, so they were removed from your selection.`,
    );
  }
  if (parts.length === 0) return null;
  return [...parts, "Review the groups and save again."].join(" ");
}

export function toggleGroupSelection(
  selectedIds: readonly string[],
  groupId: string,
  selected: boolean,
): readonly string[] {
  const without = selectedIds.filter((id) => id !== groupId);
  return selected ? [...without, groupId] : without;
}

export function sameGroupSelection(left: readonly string[], right: readonly string[]): boolean {
  const rightIds = new Set(right);
  return new Set(left).size === rightIds.size && left.every((id) => rightIds.has(id));
}

/** Turns the audience control's draft into the payload `updateAppAccess` expects. */
export function buildAppAudience(
  kind: GatewayAppAudienceKind,
  groupIds: readonly string[],
  resolve: typeof mSource = mSource,
): GatewayAppAudienceResult {
  if (kind === "groups") {
    const unique = [...new Set(groupIds)];
    if (unique.length === 0) {
      return { ok: false, message: resolve(msg("Select at least one group.")) };
    }
    if (unique.length > AUDIENCE_GROUP_MAX_COUNT) {
      return {
        ok: false,
        message: resolve(msg`Select at most ${{ AUDIENCE_GROUP_MAX_COUNT }} groups.`),
      };
    }
    return { ok: true, audience: { kind, groups: unique } };
  }
  return { ok: true, audience: { kind } };
}

export function describeAudienceSaveFailure(
  error: GatewayError,
  resolve: typeof mSource = mSource,
): GatewayAppAudienceSaveFailure {
  if (error.kind === "api_error" && error.status === 409) {
    switch (error.reason) {
      case "changed":
        return {
          message: resolve(
            msg("Access for this app changed while you were editing. Review it and save again."),
          ),
          refresh: true,
        };
      case "groups_changed":
        return {
          message: resolve(msg("A selected group was removed. Review the groups and save again.")),
          refresh: true,
        };
      default:
        return { message: formatGatewayErrorSummary(error), refresh: true };
    }
  }
  // A group that was deleted or that the actor left is refused as forbidden, not as a conflict.
  if (error.kind === "forbidden") {
    return { message: formatGatewayErrorSummary(error), refresh: true };
  }
  return { message: formatGatewayErrorSummary(error), refresh: false };
}

export function deriveAppStatus(
  app: GatewayApp,
  resolve: typeof mSource = mSource,
): GatewayAppStatus {
  if (app.activeVersion !== null) {
    return {
      label: resolve(msg("Active")),
      tone: "success",
      active: true,
      activatableVersion: null,
    };
  }
  if (app.hostDeployment && app.hostDeployment.trim().length > 0) {
    return {
      label: resolve(msg("Inactive")),
      tone: "warning",
      active: false,
      activatableVersion: app.hostDeployment,
    };
  }
  return {
    label: resolve(msg("Not active")),
    tone: "neutral",
    active: false,
    activatableVersion: null,
  };
}

/**
 * Extracts account requirements across both Executor app formats:
 * `accounts.declared` for `apps 2+` apps, and `requirements.accounts` for legacy apps.
 */
export function extractAppAccountNeeds(app: GatewayApp): readonly GatewayAppAccountNeed[] {
  const needs: GatewayAppAccountNeed[] =
    app.accounts !== undefined
      ? app.accounts.declared.map((declared) => ({
          requirement: declared.name,
          scope: declared.scope,
          providerId: declared.provider,
          providerName: declared.definition.name,
          cardinality: "one" as const,
          definition: declared.definition,
        }))
      : Object.entries(app.requirements.accounts).map(([requirement, req]) => ({
          requirement,
          scope: (req.scope ?? "user") as GatewayAccountScope,
          providerId: req.provider,
          providerName: req.definition.name,
          cardinality: req.cardinality,
          definition: req.definition,
        }));

  return needs.toSorted(
    (left, right) =>
      left.scope.localeCompare(right.scope) ||
      left.providerName.localeCompare(right.providerName) ||
      left.requirement.localeCompare(right.requirement),
  );
}

export function listAppAccountRequirements(app: GatewayApp): readonly GatewayAppRequirementItem[] {
  return extractAppAccountNeeds(app).map(
    ({ requirement, scope, providerId, providerName, cardinality }) => ({
      requirement,
      scope,
      providerId,
      providerName,
      cardinality,
    }),
  );
}

export function describeAppSource(
  app: GatewayApp,
  resolve: typeof mSource = mSource,
): string | null {
  if (app.copiedFrom) {
    return app.copiedFrom.name !== app.name
      ? resolve(msg`Catalog · ${{ value1: app.copiedFrom.name }}`)
      : resolve(msg("Catalog"));
  }
  const providers = [...new Set(listAppAccountRequirements(app).map((req) => req.providerName))];
  if (providers.length > 0) {
    return providers.join(", ");
  }
  if (app.repository) {
    return resolve(msg("Custom app"));
  }
  return null;
}

/** Merges `available` (`canUse`) and `managed` (`canManage`) resource directory views without duplicates. */
export function mergeResourceDirectories(
  available: GatewayResourceDirectory,
  managed: GatewayResourceDirectory,
): GatewayResourceDirectory {
  const appIds = new Set(available.apps.map((entry) => entry.app.id));
  const apps = [...available.apps];
  for (const entry of managed.apps) {
    if (!appIds.has(entry.app.id)) {
      appIds.add(entry.app.id);
      apps.push(entry);
    }
  }

  const accountIds = new Set(available.accounts.map((entry) => entry.account.id));
  const accounts = [...available.accounts];
  for (const entry of managed.accounts) {
    if (!accountIds.has(entry.account.id)) {
      accountIds.add(entry.account.id);
      accounts.push(entry);
    }
  }

  return {
    pendingApp: available.pendingApp || managed.pendingApp,
    apps,
    accounts,
  };
}

export function summarizeBoundAccounts(entry: GatewayResourceApp): {
  readonly summary: string | null;
  readonly hasAppScopeControls: boolean;
  readonly missingAppRequirements: number;
} {
  const requirements = listAppAccountRequirements(entry.app);
  const appReqs = requirements.filter((req) => req.scope === "app");
  const linkedReqNames = new Set(entry.appLinks.map((link) => link.requirement));
  const missingAppRequirements = appReqs.filter(
    (req) => !linkedReqNames.has(req.requirement),
  ).length;

  const parts: string[] = [];
  if (entry.appLinks.length > 0) {
    const labels = entry.appLinks.map((link) => {
      const display = link.label || link.provider;
      return link.requirement ? `${display} (${link.requirement})` : display;
    });
    parts.push(`Bound: ${labels.join(", ")}`);
  } else if (appReqs.length > 0) {
    parts.push("No shared account bound");
  }

  if (entry.linkedAccounts.length > 0) {
    parts.push(
      entry.linkedAccounts.length === 1
        ? "1 personal account linked"
        : `${entry.linkedAccounts.length} personal accounts linked`,
    );
  }

  return {
    summary: parts.length > 0 ? parts.join(" · ") : null,
    hasAppScopeControls: appReqs.length > 0 || entry.appLinks.length > 0,
    missingAppRequirements,
  };
}

export function sortGatewayApps(
  apps: readonly GatewayResourceApp[],
): readonly GatewayResourceApp[] {
  return [...apps].toSorted(
    (left, right) =>
      left.app.name.localeCompare(right.app.name) || left.app.id.localeCompare(right.app.id),
  );
}

export function filterCatalogEntries(
  entries: readonly GatewayCatalogEntry[],
  query: string,
): readonly GatewayCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? entries.filter((entry) => {
        const haystack = [
          entry.name,
          entry.description,
          entry.category ?? "",
          entry.package,
          entry.id,
        ]
          .join(" ")
          .toLowerCase();
        return haystack.includes(needle);
      })
    : entries;

  return [...filtered].toSorted((left, right) => left.name.localeCompare(right.name));
}

export function validateMcpImportInput(
  input: {
    readonly name: string;
    readonly url: string;
  },
  resolve: typeof mSource = mSource,
): McpImportValidationResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, field: "name", message: resolve(msg("Enter a name for this app.")) };
  }

  const url = input.url.trim();
  if (!url) {
    return { ok: false, field: "url", message: resolve(msg("Enter a remote MCP server URL.")) };
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return {
      ok: false,
      field: "url",
      message: resolve(msg("Enter a valid URL starting with https:// or http://.")),
    };
  }

  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || !parsed.hostname) {
    return {
      ok: false,
      field: "url",
      message: resolve(msg("MCP server URL must use https:// or http://.")),
    };
  }

  return { ok: true, name, url: parsed.toString() };
}
