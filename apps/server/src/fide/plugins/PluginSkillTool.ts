import { OrchestratorMcpFailure, type ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Only announces that the tool list changed.
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { PluginRecord } from "./PluginRecord.ts";
import { LOAD_SKILL_TOOL, PluginSkills } from "./PluginSkills.ts";
import { callerProject } from "./PluginTools.ts";

// The skill tool lives apart from `PluginSkills`: the run service imports `PluginSkills`, and
// `McpToolAccess` reaches the run service through `threadAccess`, so importing it there is a cycle.

const failure = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const makeToolkit = (isOn: (projectId: ProjectId) => boolean) =>
  Toolkit.make(
    Tool.make(LOAD_SKILL_TOOL, {
      failure: OrchestratorMcpFailure,
      failureMode: "return",
      dependencies: [McpInvocationContext, PluginSkills],
      description:
        "Load a plugin skill's instructions, then follow them. Call it when the user names a skill, or a request matches a skill's description in the plugin skills list.",
      parameters: Schema.Struct({
        skill: Schema.String.annotate({
          description: 'The skill as listed, such as "/joke:tell".',
        }),
      }),
      success: Schema.Struct({
        skill: Schema.String,
        /** Files the skill refers to are relative to this folder. */
        directory: Schema.String,
        instructions: Schema.String,
      }),
    })
      .annotate(Tool.Readonly, true)
      .annotate(Tool.Destructive, false)
      // Listed only where a plugin with skills is on, so other threads carry no extra tool.
      .annotate(McpSchema.EnabledWhen, () => {
        const projectId = callerProject();
        return projectId !== undefined && isOn(projectId);
      }),
  );

export class PluginSkillTool extends Context.Service<
  PluginSkillTool,
  {
    /** Brings the tool's listing in line with the plugin record; runs after each record change. */
    readonly sync: Effect.Effect<void>;
  }
>()("t3/fide/plugins/PluginSkillTool") {}

/**
 * Registers `fide_load_skill` with the MCP server's access checks through `register`
 * (`McpHttpServer.toolkitRegistration`, passed in because that module imports this one).
 * The tool is listed only in projects where a plugin with skills is on.
 */
export const layerTool = (register: typeof McpHttpServer.toolkitRegistration) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const record = yield* PluginRecord;
      const server = yield* McpServer.McpServer;
      let projectsWithSkills: ReadonlySet<ProjectId> = new Set();

      const refresh = record.list().pipe(
        Effect.map(
          (plugins) =>
            new Set(
              plugins.flatMap((plugin) =>
                Result.isSuccess(plugin.definition) && plugin.definition.success.skills.length > 0
                  ? plugin.enabledProjectIds
                  : [],
              ),
            ),
        ),
        Effect.catch((error) =>
          Effect.as(
            Effect.logError("Fide plugin record unreadable; listing no plugin skill tool", {
              problem: error.message,
            }),
            new Set<ProjectId>(),
          ),
        ),
        Effect.tap((projects) =>
          Effect.sync(() => {
            projectsWithSkills = projects;
          }),
        ),
        Effect.andThen(server.notifications["notifications/tools/list_changed"]({})),
      );
      yield* Effect.forkScoped(record.changes.pipe(Stream.runForEach(() => refresh)));
      yield* refresh;

      const toolkit = makeToolkit((projectId) => projectsWithSkills.has(projectId));
      return Layer.merge(
        Layer.succeed(PluginSkillTool, PluginSkillTool.of({ sync: refresh })),
        register(
          toolkit,
          McpToolAccess.toLayer(toolkit, {
            [LOAD_SKILL_TOOL]: McpToolAccess.reads(({ skill }) =>
              Effect.gen(function* () {
                const { projectId } = yield* McpInvocationContext;
                if (projectId === undefined) {
                  return yield* failure(
                    `${LOAD_SKILL_TOOL} loads a plugin skill for the calling thread's project, so call it from a thread.`,
                  );
                }
                const skills = yield* PluginSkills;
                const loaded = yield* skills
                  .load(projectId, skill)
                  .pipe(Effect.mapError((error) => failure(error.message)));
                return {
                  skill: loaded.command,
                  directory: loaded.directory,
                  instructions: loaded.instructions,
                };
              }),
            ),
          }),
        ),
      );
    }),
  );
