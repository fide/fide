import type { FideMember } from "@fide-work/auth";

import type { GatewayMemberSyncResult } from "../convexApi";
import type { GatewayError } from "./gatewayClient";
import {
  type GatewayGroup,
  type GatewayGroupInput,
  type GatewayGroupMember,
  type GatewayGroupsView,
  GROUP_DESCRIPTION_MAX_LENGTH,
  GROUP_MEMBER_MAX_COUNT,
  GROUP_NAME_MAX_LENGTH,
} from "./gatewaySchemas";

export interface GroupDraft {
  readonly name: string;
  readonly description: string;
  /** Fide user ids; the gateway's member ids are looked up only when saving. */
  readonly userIds: readonly string[];
}

export type GroupDraftValidation =
  | { readonly valid: true; readonly name: string; readonly description: string }
  | {
      readonly valid: false;
      readonly nameError: string | null;
      readonly descriptionError: string | null;
      readonly membersError: string | null;
    };

/** Trims the name and description and checks the draft against the gateway's limits. */
export function validateGroupDraft(draft: GroupDraft): GroupDraftValidation {
  const name = draft.name.trim();
  const description = draft.description.trim();
  const nameError =
    name.length === 0
      ? "Enter a group name."
      : name.length > GROUP_NAME_MAX_LENGTH
        ? `Use ${GROUP_NAME_MAX_LENGTH} characters or fewer.`
        : null;
  const descriptionError =
    description.length > GROUP_DESCRIPTION_MAX_LENGTH
      ? `Use ${GROUP_DESCRIPTION_MAX_LENGTH} characters or fewer.`
      : null;
  const membersError =
    new Set(draft.userIds).size > GROUP_MEMBER_MAX_COUNT
      ? `A group can have at most ${GROUP_MEMBER_MAX_COUNT} members.`
      : null;
  if (nameError !== null || descriptionError !== null || membersError !== null) {
    return { valid: false, nameError, descriptionError, membersError };
  }
  return { valid: true, name, description };
}

/**
 * A group's draft. `unresolvedMemberIds` lists group members missing from the member directory;
 * saving would drop them, so the editor refuses to save while any remain.
 */
export function groupDraftFromGroup(
  group: GatewayGroup | null,
  members: readonly GatewayGroupMember[],
): { readonly draft: GroupDraft; readonly unresolvedMemberIds: readonly string[] } {
  if (group === null) {
    return { draft: { name: "", description: "", userIds: [] }, unresolvedMemberIds: [] };
  }
  const userIdByMemberId = new Map(members.map((member) => [member.id, member.userId] as const));
  const userIds: string[] = [];
  const unresolvedMemberIds: string[] = [];
  for (const memberId of group.memberIds) {
    const userId = userIdByMemberId.get(memberId);
    if (userId === undefined) unresolvedMemberIds.push(memberId);
    else userIds.push(userId);
  }
  return {
    draft: { name: group.name, description: group.description, userIds },
    unresolvedMemberIds,
  };
}

/** Gateway member ids for the selected Fide users, and the users the gateway does not know yet. */
export function mapUserIdsToMemberIds(
  userIds: readonly string[],
  members: readonly GatewayGroupMember[],
): { readonly mapped: readonly string[]; readonly missing: readonly string[] } {
  const memberIdByUserId = new Map(members.map((member) => [member.userId, member.id] as const));
  const mapped: string[] = [];
  const missing: string[] = [];
  for (const userId of new Set(userIds)) {
    const memberId = memberIdByUserId.get(userId);
    if (memberId === undefined) missing.push(userId);
    else mapped.push(memberId);
  }
  return { mapped, missing };
}

export type MemberSyncAttempt =
  | {
      readonly kind: "synced";
      readonly result: GatewayMemberSyncResult;
      /** The gateway's member directory, read again after the sync. */
      readonly members: readonly GatewayGroupMember[];
    }
  /** The sync ran, but the member directory could not be read again afterwards. */
  | {
      readonly kind: "refresh_failed";
      readonly result: GatewayMemberSyncResult;
      readonly message: string;
    }
  | { readonly kind: "failed"; readonly message: string };

export type MembersResolution =
  | { readonly kind: "save"; readonly memberIds: readonly string[] }
  | {
      readonly kind: "blocked";
      /** Selected people who could not be added yet; the selection is kept for a retry. */
      readonly userIds: readonly string[];
      /** Selected people who are no longer in the workspace; they must be deselected to save. */
      readonly departedUserIds: readonly string[];
      readonly message: string | null;
    };

/**
 * Decides whether a group can be saved after syncing members the gateway did not know. Any
 * failure blocks the save, so a group is never saved with only some of the selected people.
 * People the sync skipped have left the workspace, even if the gateway still lists them or its
 * member directory could not be read again.
 */
export function resolveMembersAfterSync(
  selectedUserIds: readonly string[],
  missingUserIds: readonly string[],
  attempt: MemberSyncAttempt,
): MembersResolution {
  if (attempt.kind === "failed") {
    return {
      kind: "blocked",
      userIds: missingUserIds,
      departedUserIds: [],
      message: attempt.message,
    };
  }
  const skipped = new Set(attempt.result.skipped);
  const departedUserIds = [...new Set(selectedUserIds)].filter((userId) => skipped.has(userId));
  if (attempt.kind === "refresh_failed") {
    return {
      kind: "blocked",
      userIds: missingUserIds.filter((userId) => !skipped.has(userId)),
      departedUserIds,
      message: attempt.message,
    };
  }
  const { mapped, missing } = mapUserIdsToMemberIds(selectedUserIds, attempt.members);
  const failedUserIds = attempt.result.failed.map((failure) => failure.userId);
  const blocked = [...new Set([...missing, ...failedUserIds])].filter(
    (userId) => !skipped.has(userId),
  );
  if (blocked.length > 0 || departedUserIds.length > 0) {
    return { kind: "blocked", userIds: blocked, departedUserIds, message: null };
  }
  return { kind: "save", memberIds: mapped };
}

/** The version of a group the editor's draft is based on; save and delete send its revision. */
export interface GroupEditBase {
  readonly group: GatewayGroup;
  /** What others changed, shown next to the draft after a conflict moved the base forward. */
  readonly changes: readonly string[];
}

/**
 * The update for a group. The revision is the editor's base, never a newer one read in the
 * background, so the gateway rejects the save if anyone changed the group since it was reviewed.
 */
export function groupUpdateRequest(
  base: GroupEditBase,
  input: GatewayGroupInput,
): GatewayGroupInput & { readonly revision: string } {
  return { ...input, revision: base.group.revision };
}

/**
 * Moves the base to the group just read after a conflict and describes what changed, so the
 * admin can review it next to the kept draft before saving again. Null when the group is gone.
 * `knownMembers` names people who have since left the gateway's member list.
 */
export function rebaseAfterConflict(
  base: GroupEditBase,
  fresh: GatewayGroupsView,
  knownMembers: readonly GatewayGroupMember[],
): GroupEditBase | null {
  const group = fresh.groups.find((entry) => entry.id === base.group.id);
  if (group === undefined) return null;
  return {
    group,
    changes: describeGroupChanges(base.group, group, [...knownMembers, ...fresh.members]),
  };
}

const LISTED_MEMBERS_MAX = 5;

function listLabels(labels: readonly string[]): string {
  if (labels.length <= LISTED_MEMBERS_MAX) return labels.join(", ");
  return `${labels.slice(0, LISTED_MEMBERS_MAX).join(", ")} and ${labels.length - LISTED_MEMBERS_MAX} more`;
}

function describeGroupChanges(
  before: GatewayGroup,
  after: GatewayGroup,
  members: readonly GatewayGroupMember[],
): readonly string[] {
  const labelByMemberId = new Map(members.map((member) => [member.id, memberLabel(member)]));
  const label = (memberId: string) => labelByMemberId.get(memberId) ?? "Unknown member";
  const beforeIds = new Set(before.memberIds);
  const afterIds = new Set(after.memberIds);
  const added = after.memberIds.filter((id) => !beforeIds.has(id)).map(label);
  const removed = before.memberIds.filter((id) => !afterIds.has(id)).map(label);
  const changes: string[] = [];
  if (before.name !== after.name) changes.push(`Renamed to "${after.name}".`);
  if (before.description !== after.description) {
    changes.push(
      after.description === ""
        ? "Description removed."
        : `Description is now "${after.description}".`,
    );
  }
  if (added.length > 0) changes.push(`Added ${listLabels(added)}.`);
  if (removed.length > 0) changes.push(`Removed ${listLabels(removed)}.`);
  return changes;
}

export type GroupMutationFailure =
  | { readonly kind: "name_taken"; readonly message: string }
  /** The group or its members changed since they were read: refresh and keep the draft. */
  | { readonly kind: "stale"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

export function gatewayErrorMessage(error: GatewayError): string {
  if (error.kind === "api_error" && error.description) {
    return error.title ? `${error.title}: ${error.description}` : error.description;
  }
  return error.message;
}

export function classifyGroupMutationError(error: GatewayError): GroupMutationFailure {
  if (error.kind === "api_error" && error.status === 409 && error.tag === "GroupConflict") {
    switch (error.reason) {
      case "name_taken":
        return { kind: "name_taken", message: "Another group already uses this name." };
      case "changed":
        return {
          kind: "stale",
          message: "This group changed since you opened it. Review it and try again.",
        };
      case "members_changed":
        return {
          kind: "stale",
          message:
            "Workspace members changed since you opened this group. Review it and try again.",
        };
    }
  }
  return { kind: "error", message: gatewayErrorMessage(error) };
}

export type GroupSaveFailureStep =
  | { readonly kind: "name_taken"; readonly message: string }
  | {
      readonly kind: "read_again";
      readonly message: string;
      /** The base to move forward from the groups read again; null when creating. */
      readonly conflictBase: GroupEditBase | null;
    }
  | { readonly kind: "error"; readonly message: string };

/**
 * What the editor does after a failed save. Any stale save, a create included, reads groups again
 * and keeps the draft, so the next save maps people to fresh member ids: someone who left and
 * rejoined has a new gateway member id, and resending the old one fails again.
 */
export function groupSaveFailureStep(
  error: GatewayError,
  base: GroupEditBase | null,
): GroupSaveFailureStep {
  const failure = classifyGroupMutationError(error);
  if (failure.kind !== "stale") return failure;
  return { kind: "read_again", message: failure.message, conflictBase: base };
}

export interface GroupMemberOption {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  /** False for people no longer in the workspace: they can be deselected but not added. */
  readonly available: boolean;
}

export function memberLabel(person: { readonly name: string; readonly email: string }): string {
  return person.name || person.email || "Unknown member";
}

/**
 * Everyone who can be picked: the Fide workspace directory, so people who just joined are listed
 * before the gateway knows them. People who left (missing from the directory once it loads, or
 * skipped by the member sync) stay listed only while kept (selected now or when the editor
 * opened), so they can still be seen and removed.
 */
export function buildMemberOptions(input: {
  readonly directory: readonly FideMember[] | undefined;
  readonly gatewayMembers: readonly GatewayGroupMember[];
  readonly keptUserIds: readonly string[];
  readonly departedUserIds: readonly string[];
}): readonly GroupMemberOption[] {
  const people = new Map<string, { readonly name: string; readonly email: string }>();
  for (const member of input.gatewayMembers) people.set(member.userId, member);
  for (const member of input.directory ?? []) people.set(member.userId, member);
  const kept = new Set(input.keptUserIds);
  for (const userId of kept) if (!people.has(userId)) people.set(userId, { name: "", email: "" });

  const departed = new Set(input.departedUserIds);
  // Until the directory loads, the gateway's member list is the best knowledge of who is here.
  const inWorkspace = new Set(
    input.directory === undefined
      ? input.gatewayMembers.map((member) => member.userId)
      : input.directory.map((member) => member.userId),
  );
  const options: GroupMemberOption[] = [];
  for (const [userId, person] of people) {
    const available = inWorkspace.has(userId) && !departed.has(userId);
    if (!available && !kept.has(userId)) continue;
    options.push({ userId, name: person.name, email: person.email, available });
  }
  return options.toSorted(
    (a, b) =>
      Number(a.available) - Number(b.available) || memberLabel(a).localeCompare(memberLabel(b)),
  );
}

/** Filters by name or email; people who left always stay listed so they can be deselected. */
export function filterMemberOptions(
  options: readonly GroupMemberOption[],
  query: string,
): readonly GroupMemberOption[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return options;
  return options.filter(
    (option) =>
      !option.available ||
      option.name.toLowerCase().includes(needle) ||
      option.email.toLowerCase().includes(needle),
  );
}

/** Selected people who are no longer in the workspace; saving waits until they are deselected. */
export function findDepartedSelections(
  options: readonly GroupMemberOption[],
  selectedUserIds: readonly string[],
): readonly GroupMemberOption[] {
  const selected = new Set(selectedUserIds);
  return options.filter((option) => !option.available && selected.has(option.userId));
}

export function describeDepartedSelections(departed: readonly GroupMemberOption[]): string {
  const labels = departed.map(memberLabel);
  const verb = labels.length === 1 ? "is" : "are";
  return `${listLabels(labels)} ${verb} no longer in this workspace. Deselect them to save.`;
}

export function describeMemberCount(count: number): string {
  return count === 1 ? "1 member" : `${count} members`;
}
