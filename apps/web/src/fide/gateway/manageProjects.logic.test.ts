import { ProjectId, McpServerName } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  assignmentPatch,
  connectionServerName,
  readAssignment,
  sameAssignment,
} from "./manageProjects.logic";

const isServerName = Schema.is(McpServerName);
const a = ProjectId.make("a");
const b = ProjectId.make("b");
const url = "https://gateway.test/mcp";
const name = connectionServerName("workspace", "connection");
const server = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
const empty = { mcpServers: {}, projectSettingsOverrides: {} };
const both = {
  mcpServers: {},
  projectSettingsOverrides: {
    [a]: { defaultProjectScripts: [], mcpServers: { [name]: server, other: server } },
    [b]: { mcpServers: { [name]: server } },
  },
};
const all = { mcpServers: { [name]: server }, projectSettingsOverrides: {} };

describe("Manage projects", () => {
  it("identifies each workspace connection independently of its display name", () => {
    expect(isServerName(name)).toBe(true);
    expect(connectionServerName("other", "connection")).not.toBe(name);
    expect(connectionServerName("workspace", "other")).not.toBe(name);
    expect(readAssignment(both, name, url)).toEqual([a, b]);
    expect(readAssignment(all, name, url)).toBe("all");
    expect(readAssignment(both, "unrelated", url)).toEqual([]);
  });
  it("leaves conflicting and customized entries to the MCP editor", () => {
    expect(readAssignment(both, name, url + "/other")).toBeNull();
    expect(readAssignment({ ...both, mcpServers: all.mcpServers }, name, url)).toBeNull();
    expect(
      readAssignment(
        { ...empty, mcpServers: { [name]: { ...server, enabled: false } } },
        name,
        url,
      ),
    ).toBeNull();
    expect(
      readAssignment(
        {
          ...empty,
          projectSettingsOverrides: { [a]: { mcpServers: { [name]: { enabled: false } } } },
        },
        name,
        url,
      ),
    ).toBeNull();
  });
  it("keeps an empty selection distinct from all projects", () => {
    expect(assignmentPatch(empty, name, url, [], [])).toEqual({});
    expect(sameAssignment("all", [])).toBe(false);
    expect(sameAssignment([a, b], [b, a])).toBe(true);
    expect(assignmentPatch(empty, name, url, [], "all")).toEqual({ mcpServers: all.mcpServers });
  });
  it("can narrow all projects to two explicit projects", () => {
    expect(assignmentPatch(all, name, url, "all", [a, b])).toEqual({
      mcpServers: { [name]: null },
      projectSettingsOverrides: {
        [a]: { mcpServers: { [name]: server } },
        [b]: { mcpServers: { [name]: server } },
      },
    });
  });
  it("removes one project without touching another project or unrelated settings", () => {
    expect(assignmentPatch(both, name, url, [a, b], [b])).toEqual({
      projectSettingsOverrides: {
        [a]: { defaultProjectScripts: [], mcpServers: { other: server } },
      },
    });
  });
  it("cleans up empty overrides when switching to all projects or removing access", () => {
    const changes = {
      [a]: { defaultProjectScripts: [], mcpServers: { other: server } },
      [b]: null,
    };
    expect(assignmentPatch(both, name, url, [a, b], "all")).toEqual({
      mcpServers: all.mcpServers,
      projectSettingsOverrides: changes,
    });
    expect(assignmentPatch(both, name, url, [a, b], [])).toEqual({
      projectSettingsOverrides: changes,
    });
    expect(assignmentPatch(all, name, url, "all", [])).toEqual({ mcpServers: { [name]: null } });
  });
});
