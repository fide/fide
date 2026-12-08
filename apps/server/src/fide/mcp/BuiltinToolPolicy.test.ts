import { describe, expect, it } from "@effect/vitest";
import { FideBuiltinToolGroupId, ProjectId, type FideBuiltinToolsConfig } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Tool } from "effect/ai";

import { TOOL_CALL } from "../../mcp/McpToolExposure.ts";
import { PluginAgentToolkit } from "../plugins/PluginAgentTools.ts";
import { LOAD_SKILL_TOOL } from "../plugins/PluginSkills.ts";
import {
  builtinToolGroupsForUi,
  classifyBuiltinTool,
  evaluateBuiltinToolAccess,
  resolveEffectiveBuiltinPolicy,
  resolveEffectiveBuiltinPolicyForProjects,
  type EffectiveBuiltinPolicy,
} from "./BuiltinToolPolicy.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const open: EffectiveBuiltinPolicy = {
  enabled: true,
  restrictToProject: false,
  disabledGroups: new Set(),
  disabledTools: new Set(),
};

/**
 * Reads every toolkit folder rather than a fixed list, so a toolkit upstream adds later fails
 * this test until it is classified. `tool_call` is registered by hand in McpHttpServer.
 */
const registeredBuiltinToolNames = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const toolkitsDir = path.join(import.meta.dirname, "..", "..", "mcp", "toolkits");
  const names = new Set<string>([
    TOOL_CALL,
    LOAD_SKILL_TOOL,
    ...Object.keys(PluginAgentToolkit.tools),
  ]);
  for (const entry of yield* fs.readDirectory(toolkitsDir)) {
    if ((yield* fs.stat(path.join(toolkitsDir, entry))).type !== "Directory") continue;
    const file = path.join(toolkitsDir, entry, "tools.ts");
    const module: Record<string, unknown> = yield* Effect.promise(() => import(file));
    for (const value of Object.values(module)) {
      if (Tool.isUserDefined(value)) names.add(value.name);
      // A toolkit is a function object carrying `tools`.
      if (typeof value === "function" && "tools" in value) {
        for (const name of Object.keys(value.tools as object)) names.add(name);
      }
    }
  }
  return names;
});

describe("BuiltinToolPolicy", () => {
  it.effect("classifies every registered built-in tool", () =>
    Effect.gen(function* () {
      const registered = yield* registeredBuiltinToolNames;
      expect(registered.size).toBeGreaterThan(100);
      expect([...registered].filter((name) => classifyBuiltinTool(name) === undefined)).toEqual([]);
      const listed = builtinToolGroupsForUi().flatMap((group) => group.tools);
      const stale = listed.filter(
        (name) => !registered.has(name) && !registered.has(name.replace(/^fide_/, "t3_")),
      );
      expect(stale).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("resolves fide_* names and their hidden t3_* aliases alike, without renaming Fide-only tools", () => {
    expect(classifyBuiltinTool("fide_thread_read")).toEqual(classifyBuiltinTool("t3_thread_read"));
    expect(classifyBuiltinTool("fide_mcp_server_update")?.toolMutating).toBe(true);
    expect(classifyBuiltinTool("fide_plugin_install")?.group).toBe("plugins");
    expect(classifyBuiltinTool("t3_plugin_install")).toBeUndefined();

    const policy: EffectiveBuiltinPolicy = {
      enabled: true,
      restrictToProject: false,
      disabledGroups: new Set(["threads"] as const),
      disabledTools: new Set(),
    };
    for (const toolName of ["fide_thread_read", "t3_thread_read"]) {
      expect(
        evaluateBuiltinToolAccess({ toolName, policy, projectScope: null, externallyScoped: false })
          .allowed,
      ).toBe(false);
    }

    const perToolPolicy: EffectiveBuiltinPolicy = {
      enabled: true,
      restrictToProject: false,
      disabledGroups: new Set(),
      disabledTools: new Set(["fide_thread_read"]),
    };
    for (const toolName of ["fide_thread_read", "t3_thread_read"]) {
      expect(
        evaluateBuiltinToolAccess({
          toolName,
          policy: perToolPolicy,
          projectScope: null,
          externallyScoped: false,
        }).allowed,
      ).toBe(false);
    }
    expect(
      evaluateBuiltinToolAccess({
        toolName: "fide_thread_list",
        policy: perToolPolicy,
        projectScope: null,
        externallyScoped: false,
      }).allowed,
    ).toBe(true);
  });

  it("lets a project's own settings override the environment default, field by field", () => {
    const config: FideBuiltinToolsConfig = {
      environment: {
        enabled: true,
        restrictToProject: true,
        disabledGroups: ["html"],
        disabledTools: ["t3_thread_send"],
      },
      projects: { [projectA]: { restrictToProject: false, disabledTools: [] } },
    };
    expect(resolveEffectiveBuiltinPolicy(config, projectA)).toEqual({
      enabled: true,
      restrictToProject: false,
      disabledGroups: new Set(["html"]),
      disabledTools: new Set(),
    });
    expect(resolveEffectiveBuiltinPolicy(config, projectB)).toEqual({
      enabled: true,
      restrictToProject: true,
      disabledGroups: new Set(["html"]),
      disabledTools: new Set(["fide_thread_send"]),
    });
    expect(resolveEffectiveBuiltinPolicy({ environment: {}, projects: {} }, null)).toEqual(open);
  });

  it("denies environment administration and environment-wide tools under a project scope", () => {
    const scoped = (toolName: string) =>
      evaluateBuiltinToolAccess({
        toolName,
        policy: open,
        projectScope: new Set([projectA]),
        externallyScoped: false,
      }).allowed;
    expect(scoped("fide_project_create")).toBe(false);
    expect(scoped("t3_theme_read")).toBe(false);
    expect(scoped("fide_plugin_uninstall")).toBe(false);
    expect(scoped("fide_thread_read")).toBe(true);
    expect(scoped("tool_search")).toBe(true);
    expect(scoped("some_future_tool")).toBe(false);
    expect(
      evaluateBuiltinToolAccess({
        toolName: "fide_project_create",
        policy: open,
        projectScope: null,
        externallyScoped: false,
      }).allowed,
    ).toBe(true);
  });

  it("unions enabled groups for multi-project scopes and fails closed on empty sets", () => {
    const config: FideBuiltinToolsConfig = {
      environment: {},
      projects: {
        [projectA]: { disabledGroups: ["html", "schedules"] },
        [projectB]: { disabledGroups: ["schedules"] },
      },
    };
    const multi = resolveEffectiveBuiltinPolicyForProjects(config, new Set([projectA, projectB]));
    expect(multi.restrictToProject).toBe(true);
    expect(multi.disabledGroups).toEqual(new Set(["schedules"]));

    const empty = resolveEffectiveBuiltinPolicyForProjects(config, new Set());
    expect(empty.enabled).toBe(false);
    expect(empty.restrictToProject).toBe(true);
    expect(empty.disabledGroups.size).toBe(FideBuiltinToolGroupId.literals.length);
  });

  it("denies tool-mutating tools to external threads, honors master off, core group, and per-tool switches", () => {
    const access = (toolName: string, policy = open) =>
      evaluateBuiltinToolAccess({
        toolName,
        policy,
        projectScope: new Set([projectA]),
        externallyScoped: true,
      }).allowed;
    expect(access("fide_plugin_install")).toBe(false);
    expect(access("fide_plugin_set_enabled")).toBe(false);
    expect(access("fide_plugin_list")).toBe(true);

    const allOff: EffectiveBuiltinPolicy = {
      enabled: true,
      restrictToProject: true,
      disabledGroups: new Set(FideBuiltinToolGroupId.literals),
      disabledTools: new Set(),
    };
    expect(access("send_to_user", allOff)).toBe(false);
    expect(access("html_render", allOff)).toBe(false);
    expect(access("preview_open", allOff)).toBe(true);

    const serverDisabled: EffectiveBuiltinPolicy = {
      enabled: false,
      restrictToProject: false,
      disabledGroups: new Set(),
      disabledTools: new Set(),
    };
    expect(access("send_to_user", serverDisabled)).toBe(false);
    expect(access("preview_open", serverDisabled)).toBe(false);
  });
});
