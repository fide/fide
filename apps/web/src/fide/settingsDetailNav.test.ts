import { describe, expect, it } from "vite-plus/test";

import {
  clearFideSettingsDetailParams,
  resolveFideSettingsDetailBackNav,
} from "./settingsDetailNav";

describe("resolveFideSettingsDetailBackNav", () => {
  it("returns to the Client API project list", () => {
    expect(resolveFideSettingsDetailBackNav("/settings/access", { clientProject: "p1" })).toEqual({
      label: "All Client API projects",
      to: "/settings/access",
      clearParams: ["clientProject"],
      detailTitle: undefined,
    });
  });

  it("is null on Tools (which opens details in dialogs), list views, and other pages", () => {
    expect(resolveFideSettingsDetailBackNav("/settings/tools", { plugin: "linear" })).toBeNull();
    expect(resolveFideSettingsDetailBackNav("/settings/tools", { mcp: "github" })).toBeNull();
    expect(resolveFideSettingsDetailBackNav("/settings/tools", { skill: "review" })).toBeNull();
    expect(resolveFideSettingsDetailBackNav("/settings/access", {})).toBeNull();
    expect(resolveFideSettingsDetailBackNav("/settings/general", { plugin: "linear" })).toBeNull();
  });
});

describe("clearFideSettingsDetailParams", () => {
  it("clears only the detail params", () => {
    expect(
      clearFideSettingsDetailParams({ project: "p", machine: "m", tab: "mcp", mcp: "github" }, [
        "mcp",
        "mcpScope",
      ]),
    ).toEqual({ project: "p", machine: "m", tab: "mcp", mcp: undefined, mcpScope: undefined });
  });
});
