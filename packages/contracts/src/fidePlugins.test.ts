import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  FidePluginEntry,
  FidePluginSummary,
  FidePluginsInstallInput,
  FidePluginsPrepareInput,
  FidePluginsRetryInput,
  FidePluginsUpdateInputsInput,
} from "./fidePlugins.ts";

const decodeInstall = Schema.decodeUnknownSync(FidePluginsInstallInput);
const decodePrepare = Schema.decodeUnknownSync(FidePluginsPrepareInput);
const decodeRetry = Schema.decodeUnknownSync(FidePluginsRetryInput);
const decodeUpdateInputs = Schema.decodeUnknownSync(FidePluginsUpdateInputsInput);
const decodeEntry = Schema.decodeUnknownSync(FidePluginEntry);
const decodeSummary = Schema.decodeUnknownSync(FidePluginSummary);

describe("Fide plugin contracts", () => {
  it("installs from a folder or from a fetched checkout, with projects", () => {
    expect(decodeInstall({ root: "/plugins/joke" })).toEqual({ root: "/plugins/joke" });
    expect(
      decodeInstall({ staged: "abc", enabledProjectIds: ["project-a"], inputs: { n: 2 } }),
    ).toEqual({ staged: "abc", enabledProjectIds: ["project-a"], inputs: { n: 2 } });
    expect(() => decodeInstall({})).toThrow();
    expect(() => decodeInstall({ staged: " " })).toThrow();
    expect(() => decodePrepare({ source: "" })).toThrow();
  });

  it("reads a stored entry with and without a source", () => {
    const entry = {
      name: "joke",
      root: "/plugins/joke",
      inputs: {},
      enabledProjectIds: [],
      installedAt: "2026-11-27T00:00:00.000Z",
      definition: { status: "unavailable", problem: "gone" },
    };
    expect(decodeEntry(entry).source).toBeUndefined();
    const source = {
      kind: "github",
      repository: "fide/plugins",
      ref: "main",
      commit: "a".repeat(40),
      path: "plugins/joke",
    };
    expect(decodeEntry({ ...entry, source }).source).toEqual(source);
    expect(() => decodeEntry({ ...entry, source: { ...source, kind: "gitlab" } })).toThrow();
  });

  it("lists MCP servers from an environment that does not report what they run", () => {
    const summary = {
      status: "ok",
      format: "claude",
      skills: [],
      inputs: {},
      unsupported: [],
      warnings: [],
    };
    const older = decodeSummary({
      ...summary,
      mcpServers: [{ name: "local", transport: "stdio" }],
    });
    expect(older.mcpServers[0]?.runs).toBeUndefined();
    const current = decodeSummary({
      ...summary,
      mcpServers: [{ name: "local", transport: "stdio", runs: "node server.mjs" }],
    });
    expect(current.mcpServers[0]?.runs).toBe("node server.mjs");
  });

  it("decodes optional runtime server statuses and retry input", () => {
    const base = {
      name: "dice",
      root: "/plugins/dice",
      inputs: {},
      enabledProjectIds: [],
      installedAt: "2026-11-27T00:00:00.000Z",
      definition: { status: "unavailable", problem: "gone" },
    };
    expect(decodeEntry(base).runtime).toBeUndefined();
    const runtime = {
      mcpServers: [
        { name: "dice", status: "connected" as const, toolCount: 1 },
        { name: "coin", status: "failed" as const, problem: "ENOENT" },
        { name: "remote", status: "connecting" as const },
        { name: "idle", status: "off" as const },
      ],
      problems: ["missing tool"],
    };
    expect(decodeEntry({ ...base, runtime }).runtime).toEqual(runtime);
    expect(decodeRetry({ name: "dice" })).toEqual({ name: "dice" });
    expect(() => decodeRetry({ name: " " })).toThrow();
  });

  it("decodes sensitive input specs, redactedInputs, and updateInputs payloads", () => {
    const summary = decodeSummary({
      status: "ok",
      format: "agent-plugins",
      skills: [],
      mcpServers: [],
      inputs: {
        token: {
          type: "string",
          title: "Token",
          description: "API token.",
          required: true,
          sensitive: true,
        },
      },
      unsupported: [],
      warnings: [],
    });
    expect(summary.inputs.token?.sensitive).toBe(true);

    const entry = decodeEntry({
      name: "api",
      root: "/plugins/api",
      inputs: {},
      redactedInputs: ["token"],
      enabledProjectIds: [],
      installedAt: "2026-11-28T00:00:00.000Z",
      definition: summary,
    });
    expect(entry.redactedInputs).toEqual(["token"]);

    expect(
      decodeUpdateInputs({
        name: "api",
        inputs: { region: "us" },
        clearInputs: ["optional_token"],
      }),
    ).toEqual({
      name: "api",
      inputs: { region: "us" },
      clearInputs: ["optional_token"],
    });
    expect(() => decodeUpdateInputs({ name: " ", inputs: {} })).toThrow();
  });
});

it("preserves view declarations and rejects invalid resource URIs and view IDs", () => {
  const summary = {
    status: "ok",
    format: "agent-plugins",
    skills: [],
    mcpServers: [],
    inputs: {},
    warnings: [],
  };
  const view = {
    id: "issues",
    title: "Issues",
    source: { entry: "views/index.html" },
    tools: [{ plugin: "linear", connection: "linear", name: "list_issues" }],
    actions: ["thread.create"],
  };
  expect(decodeSummary({ ...summary, views: [view] }).views).toEqual([view]);
  for (const invalid of [
    { ...view, id: "../issues" },
    { ...view, source: { server: "board", resourceUri: "https://board.example" } },
  ]) {
    expect(() => decodeSummary({ ...summary, views: [invalid] })).toThrow();
  }
});
