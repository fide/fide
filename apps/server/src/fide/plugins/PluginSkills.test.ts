import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as NodeURL from "node:url";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import type * as EventSink from "../../orchestration-v2/EventSink.ts";
import { makePluginRpcHandlers } from "./PluginRpc.ts";
import type { PluginSource } from "./PluginSource.ts";
import { PluginRecord } from "./PluginRecord.ts";
import * as PluginSkills from "./PluginSkills.ts";
import * as PluginSkillTool from "./PluginSkillTool.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

class TurnConsumer extends Context.Service<
  TurnConsumer,
  Pick<PluginSkills.PluginSkills["Service"], "turnContext" | "expand">
>()("t3/fide/plugins/PluginSkills.test/TurnConsumer") {}

const writePlugin = (name: string, skills: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(root, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name,
        version: "0.1.0",
      }),
    );
    for (const [skill, body] of Object.entries(skills)) {
      yield* fs.makeDirectory(path.join(root, "skills", skill), { recursive: true });
      yield* fs.writeFileString(
        path.join(root, "skills", skill, "SKILL.md"),
        `---\nname: ${skill}\ndescription: Does ${skill}.\n---\n\n${body}\n`,
      );
    }
    return root;
  });

const setupWithSettings = Effect.fnUntraced(function* (
  settings?: Parameters<typeof ServerSettingsService.layerTest>[0],
) {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  const context = yield* Layer.build(
    PluginSkillTool.layerTool(McpHttpServer.toolkitRegistration).pipe(
      Layer.provideMerge(PluginSkills.layer),
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(PluginRecord.layer),
      Layer.provideMerge(ServerSettingsService.layerTest(settings)),
      Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
      Layer.provide(NodeServices.layer),
    ),
  );
  return {
    server: Context.get(context, McpServer.McpServer),
    settings: Context.get(context, ServerSettingsService),
    stateDir: Context.get(context, ServerConfig.ServerConfig).stateDir,
    record: Context.get(context, PluginRecord),
    skills: Context.get(context, PluginSkills.PluginSkills),
    tool: Context.get(context, PluginSkillTool.PluginSkillTool),
  };
});

const setup = setupWithSettings();

const asThreadIn = (projectId: ProjectId | undefined) =>
  ({
    thread: { threadId: "thread-1", providerSessionId: "session-1" },
    ...(projectId === undefined ? {} : { projectId }),
  }) as unknown as McpInvocationScope;

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-11-25",
  clientCapabilities: {},
  clientInfo: { name: "plugin-skills-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "plugin-skills-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const isListed = (server: McpServer.McpServer["Service"], projectId: ProjectId | undefined) =>
  Effect.sync(() => {
    const entry = server.tools.find(({ tool }) => tool.name === PluginSkills.LOAD_SKILL_TOOL);
    const enabledWhen = entry && Context.getOrUndefined(entry.annotations, McpSchema.EnabledWhen);
    return enabledWhen?.({ protocolVersion: "", capabilities: {} }) === true;
  }).pipe(Effect.provideService(McpInvocationContext, asThreadIn(projectId)));

const callTool = (
  server: McpServer.McpServer["Service"],
  skill: string,
  projectId: ProjectId | undefined,
) =>
  server
    .callTool({ name: PluginSkills.LOAD_SKILL_TOOL, arguments: { skill } })
    .pipe(
      Effect.provideService(McpInvocationContext, asThreadIn(projectId)),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "reports resolved overlaps once per thread and sends only the server names to Settings",
  () =>
    run(
      Effect.gen(function* () {
        const transport = {
          type: "http" as const,
          url: "https://EXAMPLE.com:443/mcp/?token=other",
        };
        const { record, skills, settings, stateDir } = yield* setupWithSettings({
          mcpServers: {
            standalone: { enabled: true, transport },
            disabled: { enabled: false, transport },
            different: {
              enabled: true,
              transport: { ...transport, url: "https://example.com/other" },
            },
          },
          projectSettingsOverrides: {
            [projectB]: { mcpServers: { standalone: { enabled: false } } },
          },
        });
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(root, ".claude-plugin"));
        yield* fs.writeFileString(
          path.join(root, ".claude-plugin/plugin.json"),
          JSON.stringify({
            name: "remote",
            userConfig: {
              host: { type: "string", title: "Host", description: "Host." },
              token: { type: "string", title: "Token", description: "Token.", sensitive: true },
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(root, ".mcp.json"),
          JSON.stringify({
            mcpServers: {
              api: {
                type: "http",
                url: "https://${user_config.host}/mcp?token=${user_config.token}",
              },
              events: { type: "sse", url: "https://${user_config.host}/mcp/" },
            },
          }),
        );
        const secret = "overlap-test-secret";
        yield* record.install({
          root,
          inputs: { host: "example.com", token: secret },
          enabledProjectIds: [projectA, projectB],
        });
        const rpc = makePluginRpcHandlers(record, {} as PluginSource["Service"], {
          settings,
          stateDir,
          path,
        });
        const forA = yield* rpc[WS_METHODS.fidePluginsOverlaps]({ projectId: projectA });
        assert.deepStrictEqual(forA.overlaps, [
          { plugin: "remote", pluginServer: "api", standaloneServer: "standalone" },
          { plugin: "remote", pluginServer: "events", standaloneServer: "standalone" },
        ]);
        assert.notInclude(JSON.stringify(forA), secret);
        const forB = yield* rpc[WS_METHODS.fidePluginsOverlaps]({ projectId: projectB });
        assert.deepStrictEqual(forB.overlaps, []);

        const thread = ThreadId.make("overlap-thread");
        const notices = yield* skills.pendingNotices(thread, projectA);
        assert.lengthOf(notices, 1);
        assert.include(notices[0]?.message, "remote/api and standalone");
        assert.notInclude(JSON.stringify(notices), secret);
        assert.notInclude(JSON.stringify(notices), "example.com");
        assert.deepStrictEqual(yield* skills.pendingNotices(thread, projectA), []);
        assert.deepStrictEqual(
          yield* skills.pendingNotices(ThreadId.make("no-overlap"), projectB),
          [],
        );
        assert.lengthOf(yield* skills.pendingNotices(ThreadId.make("second-thread"), projectA), 1);
      }),
    ),
);

it.effect("lists and loads a plugin's skills only in projects it is on for", () =>
  run(
    Effect.gen(function* () {
      const { record, skills } = yield* setup;
      const root = yield* writePlugin("joke", { tell: "Tell one joke." });
      yield* record.install({ root });
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });

      const listing = yield* skills.turnContext(projectA);
      assert.deepStrictEqual(
        listing.map((entry) => entry.key),
        ["fide_plugin_skills"],
      );
      assert.include(listing[0]?.text, "- /joke:tell: Does tell.");
      assert.include(listing[0]?.text, PluginSkills.LOAD_SKILL_TOOL);
      assert.deepStrictEqual(yield* skills.turnContext(projectB), []);

      const loaded = yield* skills.load(projectA, "/joke:tell");
      assert.strictEqual(loaded.instructions, "Tell one joke.");
      assert.strictEqual(loaded.directory, `${root}/skills/tell`);
      const refused = yield* Effect.flip(skills.load(projectB, "/joke:tell"));
      assert.include(refused.message, "No plugin skill is on for this project");
      const unknown = yield* Effect.flip(skills.load(projectA, "joke:nope"));
      assert.include(unknown.message, "the skills are /joke:tell");
    }),
  ),
);

it.effect(
  "lists fide_load_skill only where a plugin with skills is on, and refuses it elsewhere",
  () =>
    run(
      Effect.gen(function* () {
        const { server, record, tool } = yield* setup;
        const root = yield* writePlugin("joke", { tell: "Tell one joke." });
        yield* record.install({ root });
        assert.isFalse(yield* isListed(server, projectA));

        yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });
        // The change already queued a refresh; this one returns once the record is applied.
        yield* tool.sync;
        assert.isTrue(yield* isListed(server, projectA));
        assert.isFalse(yield* isListed(server, projectB));
        assert.isFalse(yield* isListed(server, undefined));

        const result = yield* callTool(server, "/joke:tell", projectA);
        assert.deepStrictEqual(result.structuredContent, {
          skill: "/joke:tell",
          directory: `${root}/skills/tell`,
          instructions: "Tell one joke.",
        });
        // Hidden tools are refused, not just unlisted.
        yield* Effect.flip(callTool(server, "/joke:tell", projectB));
        yield* Effect.flip(callTool(server, "/joke:tell", undefined));

        yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: false });
        yield* tool.sync;
        assert.isFalse(yield* isListed(server, projectA));
      }),
    ),
);

it.effect("expands a typed skill with its arguments and leaves other messages alone", () =>
  run(
    Effect.gen(function* () {
      const { record, skills } = yield* setup;
      const root = yield* writePlugin("joke", { tell: "Tell one joke." });
      const other = yield* writePlugin("other", { run: "Run it." });
      yield* record.install({ root });
      yield* record.install({ root: other });
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });

      const expanded = yield* skills.expand(projectA, "/joke:tell about Rust\nplease");
      assert.include(expanded, '<skill name="/joke:tell"');
      assert.include(expanded, "Tell one joke.");
      assert.notInclude(expanded, "description:");
      assert.isTrue(expanded.endsWith("ARGUMENTS: about Rust\nplease"));
      assert.notInclude(yield* skills.expand(projectA, "/joke:tell"), "ARGUMENTS");

      for (const text of [
        "tell a joke with /joke:tell",
        "/compact",
        "/unknown:skill args",
        "/other:run",
        "/joke:nope",
      ]) {
        assert.strictEqual(yield* skills.expand(projectA, text), text);
      }
      assert.strictEqual(yield* skills.expand(projectB, "/joke:tell"), "/joke:tell");

      // Layers that capture `PluginSkills.optional` at build time keep working after `Layer.provide`
      // ends, while layers built without `PluginSkills.layer` stay no-ops.
      const absent = yield* PluginSkills.optional;
      assert.strictEqual(yield* absent.expand(projectA, "/joke:tell"), "/joke:tell");
      assert.deepStrictEqual(yield* absent.turnContext(projectA), []);

      const consumerLayer = Layer.effect(TurnConsumer, PluginSkills.optional);
      const builtWithPlugins = yield* Layer.build(
        consumerLayer.pipe(Layer.provide(Layer.succeed(PluginSkills.PluginSkills, skills))),
      );
      const consumer = Context.get(builtWithPlugins, TurnConsumer);
      assert.include(yield* consumer.expand(projectA, "/joke:tell"), "<skill");
      assert.lengthOf(yield* consumer.turnContext(projectA), 1);
    }),
  ),
);

it.effect("fails with the plugin's problem when a typed skill's file cannot be read", () =>
  run(
    Effect.gen(function* () {
      const { record, skills } = yield* setup;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* writePlugin("joke", { tell: "Tell one joke." });
      yield* record.install({ root });
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });
      yield* fs.remove(root, { recursive: true });

      const failed = yield* Effect.flip(skills.expand(projectA, "/joke:tell"));
      assert.include(failed.message, root);
      // A message that is no typed skill never reads a plugin folder.
      assert.strictEqual(yield* skills.expand(projectA, "hello"), "hello");
      // The turn still starts; its listing is just missing.
      assert.deepStrictEqual(yield* skills.turnContext(projectA), []);
    }),
  ),
);

const turn = {
  run: {
    id: "run-1",
    threadId: ThreadId.make("thread-1"),
    providerInstanceId: "codex",
  } as unknown as OrchestrationV2Run,
  rootNode: { id: "node-1" } as unknown as OrchestrationV2ExecutionNode,
  providerThread: { id: "provider-thread-1" } as unknown as OrchestrationV2ProviderThread,
  providerTurnOrdinal: 3,
  appThread: { projectId: projectA },
};

const notices = [
  { key: "plugin-mcp-failed:joke:joke", title: "Joke failed", message: "It broke." },
  { key: "plugin-mcp-needs-auth:joke:api", title: "Joke needs sign-in", message: "Sign in." },
];

it.effect("builds a completed system notice item per plugin notice", () =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const occurredAt = yield* DateTime.now;
    const events = yield* PluginSkills.noticeEvents({
      ...turn,
      notices,
      idAllocator,
      occurredAt,
    });

    assert.deepStrictEqual(
      events.map((event) => event.payload.title),
      ["Joke failed", "Joke needs sign-in"],
    );
    assert.deepStrictEqual(
      events.map((event) => event.payload.ordinal),
      [301, 302],
    );
    assert.deepStrictEqual(
      events.map((event) => event.payload.id),
      notices.map((notice) =>
        idAllocator.derive.runSignalTurnItem({ runId: turn.run.id, signal: notice.key }),
      ),
    );
    for (const event of events) {
      assert.strictEqual(event.type, "turn-item.updated");
      assert.strictEqual(event.nodeId, turn.rootNode.id);
      assert.strictEqual(event.payload.type, "system_notice");
      assert.strictEqual(event.payload.level, "warning");
      assert.strictEqual(event.payload.status, "completed");
      assert.strictEqual(event.payload.providerThreadId, turn.providerThread.id);
    }
  }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);

it.effect("writes pending notices once and logs instead of failing when the write fails", () =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const written: Array<number> = [];
    const makeSink = (fail: boolean) =>
      ({
        writeWithEffects: (input: { readonly events: ReadonlyArray<unknown> }) => {
          written.push(input.events.length);
          return fail ? Effect.die("sink down") : Effect.succeed([]);
        },
      }) as unknown as EventSink.EventSinkV2Shape;
    const skills = (pending: typeof notices) => ({ pendingNotices: () => Effect.succeed(pending) });

    yield* PluginSkills.writePendingNotices(
      skills([]),
      { eventSink: makeSink(false), idAllocator },
      turn,
    );
    assert.deepStrictEqual(written, []);

    yield* PluginSkills.writePendingNotices(
      skills(notices),
      { eventSink: makeSink(false), idAllocator },
      turn,
    );
    assert.deepStrictEqual(written, [2]);

    yield* PluginSkills.writePendingNotices(
      skills(notices),
      { eventSink: makeSink(true), idAllocator },
      turn,
    );
    assert.deepStrictEqual(written, [2, 2]);
  }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)))),
);

it.effect("settles the run as a failed start when a typed skill cannot load", () =>
  run(
    Effect.gen(function* () {
      const { record, skills } = yield* setup;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* writePlugin("joke", { tell: "Tell one joke." });
      yield* record.install({ root });
      yield* record.setProjectEnabled({ name: "joke", projectId: projectA, enabled: true });
      const settled: Array<{ signal: string; message?: string | undefined }> = [];
      const settle = (failed: { signal: string; message?: string }) =>
        Effect.sync(() => void settled.push(failed));

      assert.include(
        (yield* PluginSkills.expandTypedSkill(skills, projectA, "/joke:tell", settle)) ?? "",
        "Tell one joke.",
      );
      assert.deepStrictEqual(settled, []);

      yield* fs.remove(root, { recursive: true });
      assert.isUndefined(
        yield* PluginSkills.expandTypedSkill(skills, projectA, "/joke:tell", settle),
      );
      assert.lengthOf(settled, 1);
      assert.strictEqual(settled[0]?.signal, "plugin-skill-failure");
      assert.include(settled[0]?.message, root);
    }),
  ),
);

// `PluginSkills.optional` falls back to no-ops, so a runtime layer that forgets the service would
// silently drop skills and notices. Building the whole runtime layer needs a full server, so this
// reads its source to confirm `layerLeaves` provides it to `layerProduction`.
it.effect("provides PluginSkills to the production services that capture it", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const source = yield* fs.readFileString(
        NodeURL.fileURLToPath(new URL("../../orchestration-v2/runtimeLayer.ts", import.meta.url)),
      );
      const leavesStart = source.indexOf("const layerLeaves = Layer.mergeAll(");
      assert.isAbove(leavesStart, -1, "layerLeaves is defined in runtimeLayer.ts");
      const leavesBlock = source.slice(leavesStart, source.indexOf("\n);\n", leavesStart));
      assert.include(leavesBlock, "PluginSkills.layer", "layerLeaves provides PluginSkills.layer");
      const prodStart = source.indexOf("export const layerProduction =");
      assert.isAbove(prodStart, -1, "layerProduction is exported in runtimeLayer.ts");
      assert.include(
        source.slice(prodStart),
        "Layer.provideMerge(layerLeaves)",
        "layerProduction provides layerLeaves",
      );
    }),
  ),
);
