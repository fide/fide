import {
  FidePluginEntry,
  FidePluginInputValues,
  FidePluginsListResult,
  FidePluginsPrepareResponse,
  OrchestratorMcpFailure,
  ProjectId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectBoundaryGuard from "../mcp/ProjectBoundaryGuard.ts";
import type { PluginError } from "./PluginRecord.ts";
import { PluginRecord } from "./PluginRecord.ts";
import { toFidePluginEntry, toPrepareResponse } from "./PluginRpc.ts";
import { PluginSource } from "./PluginSource.ts";
import { PluginToolCatalog } from "./PluginTools.ts";

const failure = (error: PluginError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  // ThreadManagementService backs McpToolAccess's caller checks.
  dependencies: [
    McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    PluginRecord,
    PluginSource,
    PluginToolCatalog,
  ],
};

const name = TrimmedNonEmptyString.annotate({ description: "The plugin's name." });

const PluginListTool = Tool.make("fide_plugin_list", {
  ...shared,
  description:
    "List the plugins installed on this environment: each one's skills, MCP servers, inputs, enabled projects, and server status.",
  success: FidePluginsListResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const PluginPrepareTool = Tool.make("fide_plugin_prepare", {
  ...shared,
  description:
    "Read a plugin before installing it, from a GitHub folder URL or a folder on this environment. If the URL is a marketplace repository (marketplace.json), returns { kind: 'marketplace', plugins } so you can pick a plugin's source URL and call fide_plugin_prepare again. Show the user what a plugin adds, then install with the returned `install` value. A GitHub checkout expires after 15 minutes.",
  parameters: Schema.Struct({
    source: TrimmedNonEmptyString.annotate({
      description:
        "A GitHub repo or folder URL, such as https://github.com/owner/repo/tree/main/plugins/name, or an absolute folder path.",
    }),
  }),
  success: FidePluginsPrepareResponse,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const PluginInstallTool = Tool.make("fide_plugin_install", {
  ...shared,
  description:
    "Install a plugin that fide_plugin_prepare returned. Never pass secret inputs: leave them out, and the user sets them in Settings → Plugins, where the plugin shows as needing configuration until then.",
  parameters: Schema.Struct({
    install: Schema.Union([
      Schema.Struct({ root: TrimmedNonEmptyString }),
      Schema.Struct({ staged: TrimmedNonEmptyString }),
    ]).annotate({ description: "The `install` value fide_plugin_prepare returned." }),
    inputs: Schema.optional(FidePluginInputValues).annotate({
      description: "Values for the plugin's non-secret inputs.",
    }),
    enabledProjectIds: Schema.optional(Schema.Array(ProjectId)).annotate({
      description: "Projects to turn the plugin on for.",
    }),
  }),
  success: FidePluginEntry,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const PluginSetEnabledTool = Tool.make("fide_plugin_set_enabled", {
  ...shared,
  description:
    "Turn an installed plugin on or off for one project. It takes effect on that project's next turn.",
  parameters: Schema.Struct({ name, projectId: ProjectId, enabled: Schema.Boolean }),
  success: FidePluginEntry,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const PluginUninstallTool = Tool.make("fide_plugin_uninstall", {
  ...shared,
  description:
    "Uninstall a plugin from this environment, turning it off for every project and deleting its saved secrets and any checkout Fide fetched.",
  parameters: Schema.Struct({ name }),
  success: Schema.Struct({ name: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const PluginAgentToolkit = Toolkit.make(
  PluginListTool,
  PluginPrepareTool,
  PluginInstallTool,
  PluginSetEnabledTool,
  PluginUninstallTool,
);

/** The same record, source, and catalog the `fide.plugins.*` RPCs use, so agents and Settings agree. */
export const layerHandlers = McpToolAccess.toLayer(PluginAgentToolkit, {
  fide_plugin_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const record = yield* PluginRecord;
      const catalog = yield* PluginToolCatalog;
      const plugins = yield* record.list().pipe(Effect.mapError(failure));
      const { projectScope } = yield* ProjectBoundaryGuard.currentBoundary;
      const entries = plugins.map((plugin) => toFidePluginEntry(plugin, catalog));
      // A project-limited caller sees only whether each plugin is on for its own project.
      return {
        plugins:
          projectScope === null
            ? entries
            : entries.map((entry) => ({
                ...entry,
                enabledProjectIds: entry.enabledProjectIds.filter((id) => projectScope.has(id)),
              })),
      };
    }),
  ),
  fide_plugin_prepare: McpToolAccess.writesEnvironment(({ source }) =>
    Effect.gen(function* () {
      const sources = yield* PluginSource;
      const result = yield* sources.prepareOrBrowse(source).pipe(Effect.mapError(failure));
      return toPrepareResponse(result);
    }),
  ),
  fide_plugin_install: McpToolAccess.writesEnvironment(({ install, inputs, enabledProjectIds }) =>
    Effect.gen(function* () {
      yield* ProjectBoundaryGuard.requirePluginTargetsAllowed(enabledProjectIds ?? []);
      const record = yield* PluginRecord;
      const sources = yield* PluginSource;
      const catalog = yield* PluginToolCatalog;
      const options = {
        withoutSecrets: true,
        ...(inputs === undefined ? {} : { inputs }),
        ...(enabledProjectIds === undefined ? {} : { enabledProjectIds }),
      };
      const installed = yield* (
        "root" in install
          ? record.install({ root: install.root, ...options })
          : sources.withStaged(install.staged, ({ root, source }) =>
              record.install({ root, source, ...options }),
            )
      ).pipe(Effect.mapError(failure));
      return toFidePluginEntry(installed, catalog);
    }),
  ),
  fide_plugin_set_enabled: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      yield* ProjectBoundaryGuard.requirePluginTargetsAllowed([input.projectId]);
      const record = yield* PluginRecord;
      const catalog = yield* PluginToolCatalog;
      // Enabling through an agent never forwards a project permission review.
      const { name, projectId, enabled } = input;
      const updated = yield* record
        .setProjectEnabled({ name, projectId, enabled })
        .pipe(Effect.mapError(failure));
      return toFidePluginEntry(updated, catalog);
    }),
  ),
  fide_plugin_uninstall: McpToolAccess.writesEnvironment(({ name }) =>
    Effect.gen(function* () {
      const record = yield* PluginRecord;
      yield* record.uninstall(name).pipe(Effect.mapError(failure));
      return { name };
    }),
  ),
});

/**
 * Registers the `fide_plugin_*` tools through `register` (`McpHttpServer.toolkitRegistration`,
 * passed in because that module imports this one). Changes need a full-access caller.
 */
export const layer = (register: typeof McpHttpServer.toolkitRegistration) =>
  register(PluginAgentToolkit, layerHandlers).pipe(Layer.provide(PluginToolCatalog.layer));
