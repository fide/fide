import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  canChooseCustomT3Home,
  groupNames,
  reviewedProjects,
  importedProviderBlock,
  importCounts,
  selection,
  shouldShowOtherMachineT3Hint,
} from "./t3ImportState";

const id = ProjectId.make("grouped");
const project = {
  sourceProjectId: id,
  title: "Example",
  revision: "r",
  workspaceRoot: "/example",
  groups: [{ id: "group", name: "Group" }],
  eligible: 2,
  unavailable: 0,
  worktrees: 0,
  providerIds: [],
  missingPaths: [],
  active: 1,
  ambiguous: 0,
  alreadyImported: 4,
};
const plain = { ...project, sourceProjectId: ProjectId.make("plain"), groups: [] };

describe("T3 import choices", () => {
  it("only requests a settings change with permission, consent and an eligible grouped selection", () => {
    const projects = [project, plain];
    expect(selection(projects, new Set([id]), true, true)).toEqual({
      offerGroups: true,
      count: 2,
      input: { projects: [{ sourceProjectId: id, revision: "r" }], enableThreadGroups: true },
    });
    expect(selection(projects, new Set([id]), true, false).input).toEqual({
      projects: [{ sourceProjectId: id, revision: "r" }],
    });
    expect(selection(projects, new Set([id]), false, true).input).toEqual({
      projects: [{ sourceProjectId: id, revision: "r" }],
    });
    expect(selection(projects, new Set([plain.sourceProjectId]), true, true).offerGroups).toBe(
      false,
    );
  });
  it("caps unique group labels without combining group identities", () => {
    const groups = ["Red", "Red", "Green", "Blue", "Gold", "Gold"].map((name, i) => ({
      name,
      id: String(i),
    }));
    expect(groupNames(groups)).toBe("Red, Green, Blue +1 more");
    expect(groupNames(groups.slice(0, 2))).toBe("Red");
  });
  it("drops stale selections and separates skipped counts", () => {
    expect(selection([{ ...project, eligible: 0 }], new Set([id]), true, true)).toEqual({
      offerGroups: false,
      count: 0,
      input: null,
    });
    expect(importCounts([project, plain])).toEqual({
      active: 2,
      unavailable: 0,
      ambiguous: 0,
      alreadyImported: 8,
      imported: 0,
      settled: 0,
      unreadable: 0,
    });
  });
});

it("requires an explicit choice before sending imported history to a different provider", () => {
  expect(importedProviderBlock("v1_import", "custom", "default", null)).toContain("custom");
  expect(importedProviderBlock("v1_import", "custom", "default", "default")).toBeNull();
  expect(importedProviderBlock("v1_import", "custom", "custom", null)).toBeNull();
  expect(importedProviderBlock(undefined, "custom", "default", null)).toBeNull();
});

it("hides prior counts and selections until a retry succeeds", () => {
  const ready = { data: { projects: [project] }, isSuccess: true, isPending: false };
  expect(reviewedProjects(ready, null)).toEqual([project]);
  expect(reviewedProjects(ready, "failed")).toEqual([]);
  expect(reviewedProjects({ ...ready, isPending: true }, null)).toEqual([]);
  expect(reviewedProjects({ ...ready, isSuccess: false }, null)).toEqual([]);
});

it("carries an explicit custom T3 home into run input and gates custom-folder access", () => {
  expect(selection([project], new Set([id]), false, false, "/custom/t3").input).toEqual({
    t3Home: "/custom/t3",
    projects: [{ sourceProjectId: id, revision: "r" }],
  });
  expect(canChooseCustomT3Home(true, true)).toBe(true);
  expect(canChooseCustomT3Home(true, false)).toBe(false);
  expect(canChooseCustomT3Home(false, true)).toBe(false);
  expect(canChooseCustomT3Home(undefined, true)).toBe(false);
});

it("shows the other-machine hint only after a successful negative availability result", () => {
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: true, data: false, error: null }),
  ).toBe(true);
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: true, data: true, error: null }),
  ).toBe(false);
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: false, data: null, error: null }),
  ).toBe(false);
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: false, data: false, error: "boom" }),
  ).toBe(false);
  expect(
    shouldShowOtherMachineT3Hint({ checked: false, isSuccess: true, data: false, error: null }),
  ).toBe(false);
});
