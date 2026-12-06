import { ProjectId, type FidePluginEntry } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { overlapsByServer, pluginProvidedMcpServers, pluginProvidedSkills } from "./projectTools";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const makePlugin = (
  name: string,
  enabledProjectIds: readonly ProjectId[],
  options: {
    readonly skills?: ReadonlyArray<{ readonly name: string; readonly description: string }>;
    readonly mcpServers?: ReadonlyArray<{
      readonly name: string;
      readonly transport: "stdio" | "streamable-http" | "sse";
      readonly runs?: string;
    }>;
  },
): FidePluginEntry => ({
  name,
  root: `/plugins/${name}`,
  inputs: {},
  redactedInputs: [],
  enabledProjectIds: [...enabledProjectIds],
  installedAt: "2026-12-02T00:00:00.000Z",
  definition: {
    status: "ok",
    format: "agent-plugins",
    skills: [...(options.skills ?? [])],
    mcpServers: [...(options.mcpServers ?? [])],
    inputs: {},
    skipped: [],
    warnings: [],
  },
});

it("groups overlap warnings by standalone server", () => {
  expect(
    overlapsByServer([
      { standaloneServer: "search", plugin: "two", pluginServer: "web" },
      { standaloneServer: "api", plugin: "one", pluginServer: "search" },
      { standaloneServer: "api", plugin: "two", pluginServer: "search" },
    ]),
  ).toEqual([
    {
      server: "api",
      owners: [
        { plugin: "one", label: "one/search" },
        { plugin: "two", label: "two/search" },
      ],
    },
    { server: "search", owners: [{ plugin: "two", label: "two/web" }] },
  ]);
});

it("lists plugin-provided skills scoped by project and search query", () => {
  const plugins = [
    makePlugin("joke", [projectA], {
      skills: [{ name: "tell", description: "Tell a short joke." }],
    }),
    makePlugin("ops", [projectB], {
      skills: [{ name: "deploy", description: "Deploy to staging." }],
    }),
  ];

  expect(pluginProvidedSkills(plugins, projectA)).toEqual([
    { plugin: "joke", name: "tell", description: "Tell a short joke.", enabledProjectCount: 1 },
  ]);
  expect(pluginProvidedSkills(plugins, null).map((row) => `${row.plugin}:${row.name}`)).toEqual([
    "ops:deploy",
    "joke:tell",
  ]);
  expect(pluginProvidedSkills(plugins, null, "staging").map((row) => row.name)).toEqual(["deploy"]);
});

it("lists plugin-provided MCP servers scoped by project or environment", () => {
  const plugins = [
    makePlugin("linear", [projectA], {
      mcpServers: [
        { name: "linear", transport: "streamable-http", runs: "https://mcp.linear.app/mcp" },
      ],
    }),
    makePlugin("dice", [], {
      mcpServers: [{ name: "dice", transport: "stdio", runs: "node dice.mjs" }],
    }),
  ];

  expect(pluginProvidedMcpServers(plugins, projectA).map((row) => row.name)).toEqual(["linear"]);
  expect(pluginProvidedMcpServers(plugins, null).map((row) => row.name)).toEqual([
    "dice",
    "linear",
  ]);
});
