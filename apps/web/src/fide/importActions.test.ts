import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  canSwitchImportEnvironment,
  closeFideImport,
  folderReviewSource,
  importRequest,
  matchesImportFolder,
  openFideImport,
} from "./importActions";

describe("import requests", () => {
  it("skips the chooser only for exactly one matching source", () => {
    expect(folderReviewSource(true, false)).toBe("t3");
    expect(folderReviewSource(false, true)).toBe("agents");
    expect(folderReviewSource(true, true)).toBe("choose");
    expect(folderReviewSource(false, false)).toBe("choose");
  });
  it("pins Review to one environment and folder until the dialog closes", () => {
    const first = {
      environmentId: EnvironmentId.make("one"),
      workspaceRoot: "/a",
      source: "choose",
    } as const;
    const next = { environmentId: EnvironmentId.make("two"), source: "agents" } as const;
    const unsubscribe = appAtomRegistry.mount(importRequest);
    try {
      expect(openFideImport(first)).toBe(true);
      expect(openFideImport(next)).toBe(false);
      expect(appAtomRegistry.get(importRequest)).toEqual(first);
      closeFideImport();
      expect(openFideImport(next)).toBe(true);
      expect(appAtomRegistry.get(importRequest)).toEqual(next);
    } finally {
      closeFideImport();
      unsubscribe();
    }
  });
  it("permits unscoped review but never broadens a supplied path", () => {
    expect(matchesImportFolder("/a", undefined)).toBe(true);
    expect(matchesImportFolder("/a", "")).toBe(false);
    expect(matchesImportFolder("/a", "/A")).toBe(false);
    expect(matchesImportFolder("/a", "/a/sub")).toBe(false);
    expect(matchesImportFolder("C:/Work/APP", "c:/work/app/")).toBe(true);
  });
  it("shows the environment selector only when allowed and another environment can import", () => {
    const a = EnvironmentId.make("a");
    const b = EnvironmentId.make("b");
    expect(canSwitchImportEnvironment({ allowEnvironmentSwitch: true }, a, [a, b])).toBe(true);
    // Keep the selector available when the selected environment disconnects so the user can switch.
    expect(canSwitchImportEnvironment({ allowEnvironmentSwitch: true }, a, [b])).toBe(true);
    expect(canSwitchImportEnvironment({ allowEnvironmentSwitch: true }, a, [a])).toBe(false);
    expect(canSwitchImportEnvironment({ allowEnvironmentSwitch: true }, a, [])).toBe(false);
    expect(canSwitchImportEnvironment({ allowEnvironmentSwitch: false }, a, [a, b])).toBe(false);
    expect(
      canSwitchImportEnvironment({ allowEnvironmentSwitch: true, workspaceRoot: "/repo" }, a, [
        a,
        b,
      ]),
    ).toBe(false);
    expect(
      canSwitchImportEnvironment({ allowEnvironmentSwitch: true, welcome: true }, a, [a, b]),
    ).toBe(false);
  });
});
