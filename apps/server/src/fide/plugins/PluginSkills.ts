import {
  OrchestratorMcpFailure,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Only announces that the tool list changed.
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import type * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import type * as EventSink from "../../orchestration-v2/EventSink.ts";
import type { PluginError } from "./PluginRecord.ts";
import { overlapsForProject } from "./PluginOverlap.ts";
import { PluginRecord } from "./PluginRecord.ts";
import { claudeLoadedPlugins } from "./ClaudeLoadedPlugins.ts";
import { callerProject, PluginToolCatalog } from "./PluginTools.ts";

export class PluginSkillError extends Schema.TaggedError<PluginSkillError>()("PluginSkillError", {
  /** What is wrong and what to change. */
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

export interface PluginSkill {
  readonly plugin: string;
  readonly name: string;
  readonly description: string;
  readonly file: string;
}

/** How users and agents name a skill, as Claude Code does. */
const commandOf = (skill: PluginSkill) => `/${skill.plugin}:${skill.name}`;

const frontmatter = /^---\r?\n[\s\S]*?\r?\n---[^\S\r\n]*(?:\r?\n|$)/;

/** A typed command opens the message: `/<plugin>:<skill>`, then optional arguments. */
const typedCommand = /^\s*(\/[a-z0-9][a-z0-9.-]*:[^\s/:]+)(?=\s|$)/;

const LISTING_KEY = "fide_plugin_skills";
const TOOLS_LISTING_KEY = "fide_plugin_tools";
export const LOAD_SKILL_TOOL = "fide_load_skill";

export interface PluginNotice {
  readonly key: string;
  readonly title: string;
  readonly message: string;
}

export class PluginSkills extends Context.Service<
  PluginSkills,
  {
    /** Skills of the plugins on in a project; fails when an enabled plugin's folder is unusable. */
    readonly forProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<PluginSkill>, PluginError>;
    /** A skill's instructions: its SKILL.md without the frontmatter that the listing already carries. */
    readonly load: (
      projectId: ProjectId,
      command: string,
    ) => Effect.Effect<
      { readonly command: string; readonly directory: string; readonly instructions: string },
      PluginError | PluginSkillError
    >;
    /** The per-turn context entries that list a project's skills. */
    readonly turnContext: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly text: string }>>;
    /**
     * A message that opens with a typed skill of this project becomes the skill's instructions
     * followed by the rest. Any other message, including another provider's command, is unchanged.
     */
    readonly expand: (
      projectId: ProjectId,
      text: string,
    ) => Effect.Effect<string, PluginError | PluginSkillError>;
    /**
     * Failed MCP servers of enabled plugins for this project, once per thread until the failure
     * changes. Also reports plugins loaded by Claude Code and configured endpoint overlaps once per thread.
     */
    readonly pendingNotices: (
      threadId: ThreadId,
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<PluginNotice>>;
  }
>()("t3/fide/plugins/PluginSkills") {}

export const layer = Layer.effect(
  PluginSkills,
  Effect.gen(function* () {
    const record = yield* PluginRecord;
    const toolCatalog = yield* PluginToolCatalog;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig;
    const serverSettings = yield* ServerSettingsService;
    const announcedFailures = new Map<ThreadId, Map<string, string>>();
    const announcedAuthNotices = new Map<ThreadId, Map<string, string>>();
    const announcedDuplicates = new Map<ThreadId, Set<string>>();
    const announcedOverlaps = new Set<ThreadId>();

    const overlapNotices = Effect.fn("PluginSkills.overlapNotices")(function* (
      threadId: ThreadId,
      projectId: ProjectId,
    ) {
      if (announcedOverlaps.has(threadId)) return [];
      const overlaps = yield* Effect.gen(function* () {
        const settings = yield* serverSettings.getSettings;
        return yield* overlapsForProject({
          projectId,
          settings,
          record,
          stateDir,
          path,
          plugins: record.list(),
        });
      }).pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("Could not check plugin MCP endpoint overlaps", { projectId, error }),
            [],
          ),
        ),
      );
      if (overlaps.length === 0 || announcedOverlaps.has(threadId)) return [];
      if (announcedOverlaps.size >= 500) {
        const oldest = announcedOverlaps.values().next().value;
        if (oldest !== undefined) announcedOverlaps.delete(oldest);
      }
      announcedOverlaps.add(threadId);
      const matches = overlaps.map(
        ({ plugin, pluginServer, standaloneServer }) =>
          `${plugin}/${pluginServer} and ${standaloneServer}`,
      );
      return [
        {
          key: "plugin-mcp-overlap",
          title: "MCP servers share the same configured endpoint",
          message: `Plugin and standalone MCP servers in this project's settings share endpoints: ${matches.join("; ")}. See Settings → Plugins.`,
        },
      ];
    });

    const duplicateNotices = Effect.fn("PluginSkills.duplicateNotices")(function* (
      threadId: ThreadId,
      projectId: ProjectId,
    ) {
      const loaded = claudeLoadedPlugins(threadId);
      if (loaded.size === 0) return [];
      const plugins = yield* record.list().pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logError(
              "Fide plugin record unreadable; not checking for duplicate Claude plugins",
              {
                problem: error.message,
              },
            ),
            [],
          ),
        ),
      );
      const enabled = plugins
        .filter((plugin) => plugin.enabledProjectIds.includes(projectId))
        .map((plugin) => plugin.name);
      let seen = announcedDuplicates.get(threadId);
      if (seen === undefined) {
        if (announcedDuplicates.size >= 500) {
          const oldest = announcedDuplicates.keys().next().value;
          if (oldest !== undefined) announcedDuplicates.delete(oldest);
        }
        seen = new Set();
        announcedDuplicates.set(threadId, seen);
      }
      const notices: Array<PluginNotice> = [];
      for (const name of [...enabled].toSorted()) {
        if (!loaded.has(name) || seen.has(name)) continue;
        seen.add(name);
        notices.push({
          key: `plugin-also-in-claude-code:${name}`,
          title: `Plugin ${name} is also loaded by Claude Code`,
          message: `Claude Code loads its own plugin named "${name}" in this session, so Claude sees both and their skills and tools may repeat. Turn off Fide's copy for this project in Settings → Plugins, or remove the plugin from Claude Code.`,
        });
      }
      return notices;
    });

    const forProject: PluginSkills["Service"]["forProject"] = Effect.fn("PluginSkills.forProject")(
      function* (projectId) {
        const enabled = yield* record.enabledForProject(projectId);
        return enabled.flatMap(({ definition }) =>
          definition.skills.map((skill) => ({ plugin: definition.name, ...skill })),
        );
      },
    );

    const load: PluginSkills["Service"]["load"] = Effect.fn("PluginSkills.load")(
      function* (projectId, requested) {
        const command = requested.startsWith("/") ? requested : `/${requested}`;
        const skills = yield* forProject(projectId);
        const skill = skills.find((candidate) => commandOf(candidate) === command);
        if (skill === undefined) {
          return yield* new PluginSkillError({
            problem:
              skills.length === 0
                ? `No plugin skill is on for this project, so ${command} is not available.`
                : `${command} is not a skill on for this project; the skills are ${skills.map(commandOf).join(", ")}.`,
          });
        }
        const text = yield* fs.readFileString(skill.file).pipe(
          Effect.mapError(
            (cause) =>
              new PluginSkillError({
                problem: `${skill.file} cannot be read (${cause.message}); restore the plugin's folder or reinstall the plugin.`,
              }),
          ),
        );
        return {
          command,
          directory: path.dirname(skill.file),
          instructions: text.replace(frontmatter, "").trim(),
        };
      },
    );

    return PluginSkills.of({
      forProject,
      load,
      turnContext: Effect.fn("PluginSkills.turnContext")(function* (projectId) {
        const skills = yield* forProject(projectId).pipe(
          // A turn still runs without the listing; `load` and typed skills fail with the same problem.
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning("Fide plugin skills could not be listed", {
                projectId,
                problem: error.message,
              }),
              [] as ReadonlyArray<PluginSkill>,
            ),
          ),
        );
        const entries: Array<{ readonly key: string; readonly text: string }> = [];
        if (skills.length > 0) {
          entries.push({
            key: LISTING_KEY,
            text: [
              `Plugin skills on in this project. When the user names one, or a request matches a skill's description, call the ${LOAD_SKILL_TOOL} tool with its name and follow the instructions it returns.`,
              "",
              ...skills.map((skill) => `- ${commandOf(skill)}: ${skill.description}`),
            ].join("\n"),
          });
        }
        const pluginTools = toolCatalog.forProject(projectId);
        if (pluginTools.length > 0) {
          entries.push({
            key: TOOLS_LISTING_KEY,
            text: [
              "Plugin MCP tools on in this project (on the fide MCP server; use tool_search and tool_call if they are not declared directly):",
              "",
              ...pluginTools.map((entry) =>
                entry.description
                  ? `- ${entry.plugin} (${entry.description}): ${entry.tools.join(", ")}`
                  : `- ${entry.plugin}: ${entry.tools.join(", ")}`,
              ),
            ].join("\n"),
          });
        }
        return entries;
      }),
      expand: Effect.fn("PluginSkills.expand")(function* (projectId, text) {
        const typed = typedCommand.exec(text)?.[1];
        if (typed === undefined) return text;
        const skills = yield* forProject(projectId);
        if (!skills.some((skill) => commandOf(skill) === typed)) return text;
        const loaded = yield* load(projectId, typed);
        const rest = text.slice(text.indexOf(typed) + typed.length).trim();
        return [
          `The user ran the plugin skill ${loaded.command}. Follow its instructions.`,
          "",
          `<skill name="${loaded.command}" directory="${loaded.directory}">`,
          loaded.instructions,
          "</skill>",
          ...(rest === "" ? [] : ["", `ARGUMENTS: ${rest}`]),
        ].join("\n");
      }),
      pendingNotices: Effect.fn("PluginSkills.pendingNotices")(function* (threadId, projectId) {
        const duplicates = yield* duplicateNotices(threadId, projectId);
        const failures = toolCatalog.failuresForProject(projectId);
        const authNotices = toolCatalog.authNoticesForProject(projectId);
        const notices: Array<PluginNotice> = [
          ...duplicates,
          ...(yield* overlapNotices(threadId, projectId)),
        ];

        if (failures.length === 0) {
          announcedFailures.delete(threadId);
        } else {
          const activeKeys = new Set(failures.map((entry) => `${entry.plugin}/${entry.server}`));
          let seen = announcedFailures.get(threadId);
          if (seen === undefined) {
            if (announcedFailures.size >= 500) {
              const oldest = announcedFailures.keys().next().value;
              if (oldest !== undefined) announcedFailures.delete(oldest);
            }
            seen = new Map();
            announcedFailures.set(threadId, seen);
          } else {
            for (const key of seen.keys()) {
              if (!activeKeys.has(key)) seen.delete(key);
            }
          }
          for (const failure of failures) {
            const serverKey = `${failure.plugin}/${failure.server}`;
            if (seen.get(serverKey) === failure.problem) continue;
            seen.set(serverKey, failure.problem);
            const label =
              failure.server === failure.plugin
                ? failure.plugin
                : `${failure.plugin}/${failure.server}`;
            notices.push({
              key: `plugin-mcp-failed:${failure.plugin}:${failure.server}`,
              title: `Plugin MCP server ${label} failed to start`,
              message: `${failure.problem}. Check Settings → Plugins to retry.`,
            });
          }
        }

        if (authNotices.length === 0) {
          announcedAuthNotices.delete(threadId);
        } else {
          const activeKeys = new Set(authNotices.map((entry) => `${entry.plugin}/${entry.server}`));
          let seen = announcedAuthNotices.get(threadId);
          if (seen === undefined) {
            if (announcedAuthNotices.size >= 500) {
              const oldest = announcedAuthNotices.keys().next().value;
              if (oldest !== undefined) announcedAuthNotices.delete(oldest);
            }
            seen = new Map();
            announcedAuthNotices.set(threadId, seen);
          } else {
            for (const key of seen.keys()) {
              if (!activeKeys.has(key)) seen.delete(key);
            }
          }
          for (const entry of authNotices) {
            const serverKey = `${entry.plugin}/${entry.server}`;
            const fingerprint = `${entry.hasGrant ? "reconnect" : "signin"}:${entry.problem}`;
            if (seen.get(serverKey) === fingerprint) continue;
            seen.set(serverKey, fingerprint);
            const label =
              entry.server === entry.plugin ? entry.plugin : `${entry.plugin}/${entry.server}`;
            notices.push({
              key: `plugin-mcp-needs-auth:${entry.plugin}:${entry.server}`,
              title: entry.hasGrant
                ? `Plugin MCP server ${label} needs to reconnect`
                : `Plugin MCP server ${label} needs sign-in`,
              message: entry.problem,
            });
          }
        }

        return notices;
      }),
    });
  }),
).pipe(Layer.provide(PluginRecord.layer), Layer.provide(PluginToolCatalog.layer));

/**
 * Captures `PluginSkills` when a service layer is built so its methods still see the service
 * after `Layer.provide(PluginSkills.layer)` ends, while test layers without plugins stay no-ops.
 * The service is optional only so upstream orchestration-v2 test layers stay untouched; the
 * production runtime layer must provide it (see `PluginSkills.test.ts`).
 */
export const optional = Effect.map(
  Effect.serviceOption(PluginSkills),
  Option.getOrElse(
    (): Pick<PluginSkills["Service"], "turnContext" | "expand" | "pendingNotices"> => ({
      turnContext: () => Effect.succeed([]),
      expand: (_projectId, text) => Effect.succeed(text),
      pendingNotices: () => Effect.succeed([]),
    }),
  ),
);

/** The `turn-item.updated` events that show plugin notices in a run's timeline. */
export const noticeEvents = Effect.fn("PluginSkills.noticeEvents")(function* (input: {
  readonly notices: ReadonlyArray<PluginNotice>;
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnOrdinal: number;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly occurredAt: DateTime.Utc;
}) {
  const { run, rootNode, providerThread, occurredAt } = input;
  return yield* Effect.forEach(input.notices, (notice, index) =>
    Effect.map(input.idAllocator.allocate.event({ threadId: run.threadId }), (id) => ({
      id,
      type: "turn-item.updated" as const,
      threadId: run.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt,
      payload: {
        id: input.idAllocator.derive.runSignalTurnItem({ runId: run.id, signal: notice.key }),
        threadId: run.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: input.providerTurnOrdinal * 100 + index + 1,
        status: "completed" as const,
        type: "system_notice" as const,
        level: "warning" as const,
        title: notice.title,
        message: notice.message,
        startedAt: occurredAt,
        completedAt: occurredAt,
        updatedAt: occurredAt,
      },
    })),
  );
});

/** Writes the project's pending plugin notices into a run's timeline; a failed write is logged. */
export const writePendingNotices = Effect.fn("PluginSkills.writePendingNotices")(function* (
  skills: Pick<PluginSkills["Service"], "pendingNotices">,
  services: {
    readonly eventSink: EventSink.EventSinkV2Shape;
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  },
  turn: {
    readonly run: OrchestrationV2Run;
    readonly appThread: { readonly projectId: ProjectId };
    readonly rootNode: OrchestrationV2ExecutionNode;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly providerTurnOrdinal: number;
  },
) {
  const notices = yield* skills.pendingNotices(turn.run.threadId, turn.appThread.projectId);
  if (notices.length === 0) return;
  yield* Effect.gen(function* () {
    const events = yield* noticeEvents({
      notices,
      run: turn.run,
      rootNode: turn.rootNode,
      providerThread: turn.providerThread,
      providerTurnOrdinal: turn.providerTurnOrdinal,
      idAllocator: services.idAllocator,
      occurredAt: yield* DateTime.now,
    });
    yield* services.eventSink.writeWithEffects({ effects: [], events });
  }).pipe(Effect.ignoreCause({ log: true, message: "Failed to write plugin MCP failure notice." }));
});

/**
 * Expands a typed skill in a turn's message. A skill that cannot load settles the run as a
 * failed start through `settleStartFailure` and returns `undefined`.
 */
export const expandTypedSkill = Effect.fn("PluginSkills.expandTypedSkill")(function* <E, R>(
  skills: Pick<PluginSkills["Service"], "expand">,
  projectId: ProjectId,
  text: string,
  settleStartFailure: (failed: {
    readonly signal: string;
    readonly title: string;
    readonly error: Error;
    readonly message?: string;
  }) => Effect.Effect<void, E, R>,
) {
  const expanded = yield* Effect.result(skills.expand(projectId, text));
  if (expanded._tag === "Success") return expanded.success;
  yield* settleStartFailure({
    signal: "plugin-skill-failure",
    title: "Plugin skill failed to load",
    error: expanded.failure,
    message: expanded.failure.message,
  });
  return undefined;
});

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
>()("t3/fide/plugins/PluginSkills/PluginSkillTool") {}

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
