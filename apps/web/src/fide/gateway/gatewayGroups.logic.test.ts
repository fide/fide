import { describe, expect, it } from "vite-plus/test";

import type { GatewayError } from "./gatewayClient";
import {
  buildMemberOptions,
  classifyGroupMutationError,
  describeDepartedSelections,
  filterMemberOptions,
  findDepartedSelections,
  type GroupEditBase,
  groupDraftFromGroup,
  groupSaveFailureStep,
  groupUpdateRequest,
  mapUserIdsToMemberIds,
  type MemberSyncAttempt,
  rebaseAfterConflict,
  resolveMembersAfterSync,
  validateGroupDraft,
} from "./gatewayGroups.logic";
import type { GatewayGroup, GatewayGroupMember, GatewayGroupsView } from "./gatewaySchemas";

function member(id: string, userId: string, name = userId): GatewayGroupMember {
  return { id, userId, name, email: `${userId}@example.com`, image: null };
}

function directoryEntry(userId: string, name = userId) {
  return { userId, name, email: `${userId}@example.com`, role: "member" as const };
}

function groupAt(revision: string, overrides: Partial<GatewayGroup> = {}): GatewayGroup {
  return { id: "g1", revision, name: "Ops", description: "", memberIds: ["m1"], ...overrides };
}

function groupsView(groups: GatewayGroup[], members: GatewayGroupMember[]): GatewayGroupsView {
  return { groups, members, canManage: true };
}

function conflict(reason: string): GatewayError {
  return {
    kind: "api_error",
    status: 409,
    tag: "GroupConflict",
    reason,
    message: "conflict",
  };
}

describe("validateGroupDraft", () => {
  it("trims the name and description it returns", () => {
    expect(
      validateGroupDraft({ name: "  Engineering ", description: " Builds it \n", userIds: [] }),
    ).toEqual({
      valid: true,
      name: "Engineering",
      description: "Builds it",
    });
  });

  it("rejects a blank name and checks lengths after trimming", () => {
    expect(validateGroupDraft({ name: "   ", description: "", userIds: [] })).toMatchObject({
      valid: false,
      nameError: "Enter a group name.",
      descriptionError: null,
    });
    expect(
      validateGroupDraft({ name: ` ${"a".repeat(80)} `, description: "", userIds: [] }).valid,
    ).toBe(true);
    expect(
      validateGroupDraft({ name: "a".repeat(81), description: "", userIds: [] }),
    ).toMatchObject({
      valid: false,
      nameError: expect.stringContaining("80"),
    });
    expect(
      validateGroupDraft({ name: "Ops", description: "d".repeat(241), userIds: [] }),
    ).toMatchObject({
      valid: false,
      nameError: null,
      descriptionError: expect.stringContaining("240"),
    });
  });

  it("allows up to 10000 distinct members", () => {
    const userIds = Array.from({ length: 10000 }, (_, index) => `u${index}`);
    expect(validateGroupDraft({ name: "Ops", description: "", userIds }).valid).toBe(true);
    expect(
      validateGroupDraft({ name: "Ops", description: "", userIds: [...userIds, "u0"] }).valid,
    ).toBe(true);
    expect(
      validateGroupDraft({ name: "Ops", description: "", userIds: [...userIds, "extra"] }),
    ).toMatchObject({ valid: false, membersError: expect.stringContaining("10000") });
  });
});

describe("mapUserIdsToMemberIds", () => {
  it("maps known users to gateway member ids and lists the rest, once each", () => {
    const members = [member("m1", "u1"), member("m2", "u2")];
    expect(mapUserIdsToMemberIds(["u2", "u3", "u1", "u2"], members)).toEqual({
      mapped: ["m2", "m1"],
      missing: ["u3"],
    });
  });
});

describe("groupDraftFromGroup", () => {
  it("selects the group's members by user id and reports members it cannot place", () => {
    const { draft, unresolvedMemberIds } = groupDraftFromGroup(
      { id: "g1", revision: "r1", name: "Ops", description: "", memberIds: ["m1", "gone"] },
      [member("m1", "u1")],
    );
    expect(draft.userIds).toEqual(["u1"]);
    expect(unresolvedMemberIds).toEqual(["gone"]);
  });
});

describe("resolveMembersAfterSync", () => {
  const synced = (
    members: GatewayGroupMember[],
    failed: { userId: string; error: string }[] = [],
    skipped: string[] = [],
  ): MemberSyncAttempt => ({
    kind: "synced",
    result: { ok: failed.length === 0, synced: [], skipped, failed },
    members,
  });

  it("saves every selected member once the sync placed them all", () => {
    expect(
      resolveMembersAfterSync(
        ["u1", "u2"],
        ["u2"],
        synced([member("m1", "u1"), member("m2", "u2")]),
      ),
    ).toEqual({ kind: "save", memberIds: ["m1", "m2"] });
  });

  it("blocks the save while anyone selected is still unknown to the gateway", () => {
    expect(resolveMembersAfterSync(["u1", "u2"], ["u2"], synced([member("m1", "u1")]))).toEqual({
      kind: "blocked",
      userIds: ["u2"],
      departedUserIds: [],
      message: null,
    });
  });

  it("blocks the save when the sync reports a failure", () => {
    const result = resolveMembersAfterSync(
      ["u1", "u2"],
      ["u2"],
      synced([member("m1", "u1"), member("m2", "u2")], [{ userId: "u2", error: "502" }]),
    );
    expect(result).toEqual({
      kind: "blocked",
      userIds: ["u2"],
      departedUserIds: [],
      message: null,
    });
  });

  it("blocks people the sync skipped as departed, even with a stale gateway mapping", () => {
    const result = resolveMembersAfterSync(
      ["u1", "u2"],
      ["u2"],
      synced([member("m1", "u1"), member("m2", "u2")], [], ["u2"]),
    );
    expect(result).toEqual({
      kind: "blocked",
      userIds: [],
      departedUserIds: ["u2"],
      message: null,
    });
  });

  it("marks skipped people departed even when the member directory could not be read again", () => {
    const result = resolveMembersAfterSync(["u1", "u2", "u3"], ["u2", "u3"], {
      kind: "refresh_failed",
      result: { ok: true, synced: ["u3"], skipped: ["u2"], failed: [] },
      message: "Could not read workspace members again.",
    });
    expect(result).toEqual({
      kind: "blocked",
      userIds: ["u3"],
      departedUserIds: ["u2"],
      message: "Could not read workspace members again.",
    });
  });

  it("blocks the save with the reason when the sync could not run", () => {
    expect(
      resolveMembersAfterSync(["u1", "u2"], ["u2"], { kind: "failed", message: "Not allowed." }),
    ).toEqual({ kind: "blocked", userIds: ["u2"], departedUserIds: [], message: "Not allowed." });
  });
});

describe("classifyGroupMutationError", () => {
  it("maps group conflicts to the name field or a refresh", () => {
    expect(classifyGroupMutationError(conflict("name_taken")).kind).toBe("name_taken");
    expect(classifyGroupMutationError(conflict("changed")).kind).toBe("stale");
    expect(classifyGroupMutationError(conflict("members_changed")).kind).toBe("stale");
  });

  it("shows the gateway's message for anything else", () => {
    expect(
      classifyGroupMutationError({
        kind: "api_error",
        status: 404,
        tag: "GroupNotFound",
        message: "This group does not exist, or you are not a member of it.",
      }),
    ).toEqual({
      kind: "error",
      message: "This group does not exist, or you are not a member of it.",
    });
  });
});

describe("groupSaveFailureStep", () => {
  it("reads groups again after a stale create so the next save uses fresh member ids", () => {
    const step = groupSaveFailureStep(conflict("members_changed"), null);
    expect(step).toMatchObject({ kind: "read_again", conflictBase: null });

    // u2 left and rejoined: the gateway now knows them as m9, not m2.
    const stale = [member("m1", "u1"), member("m2", "u2")];
    const fresh = [member("m1", "u1"), member("m9", "u2")];
    expect(mapUserIdsToMemberIds(["u1", "u2"], stale).mapped).toEqual(["m1", "m2"]);
    expect(mapUserIdsToMemberIds(["u1", "u2"], fresh).mapped).toEqual(["m1", "m9"]);
  });

  it("rebases a stale edit and passes other failures through", () => {
    const base: GroupEditBase = { group: groupAt("r1"), changes: [] };
    expect(groupSaveFailureStep(conflict("changed"), base)).toMatchObject({
      kind: "read_again",
      conflictBase: base,
    });
    expect(groupSaveFailureStep(conflict("name_taken"), base).kind).toBe("name_taken");
  });
});

describe("groupUpdateRequest", () => {
  it("sends the editor's base revision, not a newer one refreshed in the background", () => {
    // The editor opened at r1; Settings has since refreshed the group to r2 in the background.
    const base: GroupEditBase = { group: groupAt("r1"), changes: [] };
    expect(groupUpdateRequest(base, { name: "Ops", description: "", memberIds: ["m1"] })).toEqual({
      name: "Ops",
      description: "",
      memberIds: ["m1"],
      revision: "r1",
    });
  });
});

describe("rebaseAfterConflict", () => {
  const base: GroupEditBase = {
    group: groupAt("r1", { memberIds: ["m1", "m2"] }),
    changes: [],
  };
  const known = [member("m1", "u1", "Ada"), member("m2", "u2", "Bo")];

  it("moves to the fresh revision and describes what someone else changed", () => {
    const fresh = groupsView(
      [
        groupAt("r2", {
          name: "Platform",
          description: "Runs it",
          memberIds: ["m1", "m3"],
        }),
      ],
      [member("m1", "u1", "Ada"), member("m3", "u3", "Cy")],
    );
    const next = rebaseAfterConflict(base, fresh, known);
    expect(next?.group.revision).toBe("r2");
    expect(next?.changes).toEqual([
      'Renamed to "Platform".',
      'Description is now "Runs it".',
      "Added Cy.",
      "Removed Bo.",
    ]);
  });

  it("lists no changes when only workspace members moved", () => {
    const fresh = groupsView([groupAt("r1", { memberIds: ["m1", "m2"] })], known);
    expect(rebaseAfterConflict(base, fresh, known)).toEqual({
      group: fresh.groups[0],
      changes: [],
    });
  });

  it("reports a group that was deleted", () => {
    expect(rebaseAfterConflict(base, groupsView([], known), known)).toBeNull();
  });
});

describe("buildMemberOptions", () => {
  it("lists the directory and drops gateway-only people unless they are kept", () => {
    const options = buildMemberOptions({
      directory: [directoryEntry("u1", "Ada"), directoryEntry("u3", "Cy")],
      gatewayMembers: [member("m1", "u1", "Old name"), member("m2", "u2", "Bo")],
      keptUserIds: [],
      departedUserIds: [],
    });
    expect(options.map((option) => [option.userId, option.name, option.available])).toEqual([
      ["u1", "Ada", true],
      ["u3", "Cy", true],
    ]);
  });

  it("keeps selected people who left listed, first and unavailable, so they can be deselected", () => {
    const options = buildMemberOptions({
      directory: [directoryEntry("u1", "Ada"), directoryEntry("u3", "Cy")],
      gatewayMembers: [member("m1", "u1", "Ada"), member("m2", "u2", "Bo")],
      keptUserIds: ["u2", "u9", "u3"],
      departedUserIds: ["u3"],
    });
    expect(options.map((option) => [option.userId, option.available])).toEqual([
      ["u2", false],
      ["u3", false],
      ["u9", false],
      ["u1", true],
    ]);
    expect(filterMemberOptions(options, "ada").map((option) => option.userId)).toEqual([
      "u2",
      "u3",
      "u9",
      "u1",
    ]);

    const departed = findDepartedSelections(options, ["u1", "u2"]);
    expect(departed.map((option) => option.userId)).toEqual(["u2"]);
    expect(describeDepartedSelections(departed)).toBe(
      "Bo is no longer in this workspace. Deselect them to save.",
    );
    expect(findDepartedSelections(options, ["u1"])).toEqual([]);
  });

  it("treats gateway members as present until the directory loads", () => {
    const options = buildMemberOptions({
      directory: undefined,
      gatewayMembers: [member("m1", "u1", "Ada")],
      keptUserIds: ["u1"],
      departedUserIds: [],
    });
    expect(options).toEqual([
      { userId: "u1", name: "Ada", email: "u1@example.com", available: true },
    ]);
  });
});
