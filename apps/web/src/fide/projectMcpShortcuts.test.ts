import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { addProjectServerPatch, projectMcpShortcuts } from "./projectMcpShortcuts";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const member = (id: string, environmentId = local) => ({ id: ProjectId.make(id), environmentId });
const shared = { memberProjects: [member("a"), member("b"), member("remote", remote)] };
const other = { memberProjects: [member("c")] };
const server = {
  enabled: true,
  transport: { type: "http" as const, url: "https://example.test/mcp", headers: [] },
};

it("counts project server rows across local checkouts, excluding inherited switches and other environments", () => {
  const settings = {
    projectSettingsOverrides: {
      [ProjectId.make("a")]: { mcpServers: { one: server, inherited: { enabled: false } } },
      [ProjectId.make("b")]: { mcpServers: { two: { ...server, enabled: false } } },
      [ProjectId.make("remote")]: { mcpServers: { three: server } },
      [ProjectId.make("c")]: { mcpServers: { inherited: { enabled: true } } },
    },
  };
  expect(projectMcpShortcuts([shared, other], local, settings)).toEqual([
    { group: shared, count: 2 },
  ]);
  expect(projectMcpShortcuts([shared, other], remote, settings)).toEqual([
    { group: shared, count: 1 },
  ]);
});
it("hides shortcuts without project servers in the current environment", () => {
  expect(projectMcpShortcuts([other], local, null)).toEqual([]);
  expect(projectMcpShortcuts([other], local, { projectSettingsOverrides: {} })).toEqual([]);
  expect(
    projectMcpShortcuts([other], remote, {
      projectSettingsOverrides: { [ProjectId.make("c")]: { mcpServers: { one: server } } },
    }),
  ).toEqual([]);
});

it("adds only to the chosen checkout and retains its other overrides", () => {
  const id = ProjectId.make("a");
  const previous = {
    disabledSkills: { one: true },
    mcpServers: { inherited: { enabled: false }, other: server },
  };
  const settings = {
    projectSettingsOverrides: {
      [id]: previous,
      [ProjectId.make("b")]: { mcpServers: { other: server } },
    },
  };
  expect(addProjectServerPatch(settings, id, "new", server)).toEqual({
    projectSettingsOverrides: {
      [id]: { ...previous, mcpServers: { ...previous.mcpServers, new: server } },
    },
  });
});
it("excludes assignments already shown under workspace servers from project counts", () => {
  const settings = {
    projectSettingsOverrides: {
      [ProjectId.make("a")]: { mcpServers: { assigned: server, local: server } },
    },
  };
  expect(projectMcpShortcuts([shared], local, settings, new Set(["assigned"]))).toEqual([
    { group: shared, count: 1 },
  ]);
  expect(projectMcpShortcuts([shared], local, settings, new Set(["assigned", "local"]))).toEqual(
    [],
  );
});
