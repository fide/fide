// oxlint-disable-next-line effecttsgo/node-builtin-import -- Local stub HTTP MCP server for test fixture.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NativeConfigs from "./NativeMcpConfigs.ts";
import { assert, it, vi } from "@effect/vitest";
import { FidePluginError, ProjectId, ThreadId, WS_METHODS } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { McpSchema, McpServer } from "effect/ai";
import { FetchHttpClient } from "effect/http";

import * as ServerConfig from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as McpToolExposure from "../../mcp/McpToolExposure.ts";
import { recordClaudeLoadedPlugins } from "./ClaudeLoadedPlugins.ts";
import { PluginRecord } from "./PluginRecord.ts";
import {
  toFidePluginEntry,
  makePluginRpcHandlers,
  type PluginProjectContext,
} from "./PluginRpc.ts";
import * as PluginSkills from "./PluginSkills.ts";
import type { PluginSource } from "./PluginSource.ts";
import * as PluginTools from "./PluginTools.ts";
import {
  composePluginToolMiddleware,
  maxOutputCharsMiddleware,
  redactSecretsMiddleware,
  type PluginToolCallMiddleware,
} from "./PluginToolMiddleware.ts";

const unusedProjectContext = {} as PluginProjectContext;

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const threadA = ThreadId.make("thread-a");

// A tools-only MCP server over newline-delimited JSON-RPC, as the `dice` plugin ships.
const serverSource = `
import { createInterface } from "node:readline";
const tools = [
  { name: "greet", description: "Greets.", inputSchema: { type: "object", properties: { who: { type: "string" } } }, _meta: { ui: { resourceUri: "ui://greeter/view" } } },
  { name: "hidden", description: "Not picked.", inputSchema: { type: "object" } },
  { name: "view_helper", description: "App-only view helper.", inputSchema: { type: "object" }, _meta: { ui: { visibility: ["app"] } } },
];
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    return send({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "greeter", version: "0.1.0" } } });
  }
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
  if (method === "tools/call") {
    const text = process.env.GREETING + ", " + (params.arguments?.who ?? "nobody");
    return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported" } });
});
`;

const writePlugin = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(path.join(root, "server.mjs"), serverSource);
  yield* fs.writeFileString(
    path.join(root, "plugin.json"),
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: "greeter",
      version: "0.1.0",
      description: "Greets people by name.",
      extensions: {
        "work.fide": {
          inputs: {
            greeting: { type: "string", title: "Greeting", description: "Hi.", default: "Hello" },
          },
          mcpServers: {
            greeter: { env: { GREETING: "${inputs.greeting}" }, tools: ["greet"] },
          },
        },
      },
    }),
  );
  yield* fs.writeFileString(
    path.join(root, "mcp.json"),
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
      mcpServers: {
        greeter: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/server.mjs"] },
      },
    }),
  );
  return root;
});

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  const context = yield* Layer.build(
    Layer.mergeAll(PluginTools.layer, PluginSkills.layer, McpHttpServer.layerToolSearch).pipe(
      Layer.provideMerge(PluginTools.PluginToolCatalog.layer),
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(PluginRecord.layer),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(NodeServices.layer),
    ),
  );
  return {
    settings: Context.get(context, ServerSettingsService),
    server: Context.get(context, McpServer.McpServer),
    record: Context.get(context, PluginRecord),
    tools: Context.get(context, PluginTools.PluginTools),
    catalog: Context.get(context, PluginTools.PluginToolCatalog),
    skills: Context.get(context, PluginSkills.PluginSkills),
  };
});

const asThreadIn = (projectId: ProjectId | undefined) =>
  ({
    thread: { threadId: "thread-1", providerSessionId: "session-1" },
    ...(projectId === undefined ? {} : { projectId }),
  }) as unknown as McpInvocationScope;

const registered = (server: McpServer.McpServer["Service"], name: string) =>
  server.tools.find(({ tool }) => tool.name === name);

const visibleIn = (
  server: McpServer.McpServer["Service"],
  name: string,
  projectId: ProjectId | undefined,
) =>
  Effect.sync(() => {
    const entry = registered(server, name);
    const enabledWhen = entry && Context.getOrUndefined(entry.annotations, McpSchema.EnabledWhen);
    return enabledWhen?.({ protocolVersion: "", capabilities: {} }) === true;
  }).pipe(Effect.provideService(McpInvocationContext, asThreadIn(projectId)));

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-11-25",
  clientCapabilities: {},
  clientInfo: { name: "plugin-tools-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "plugin-tools-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const call = (
  server: McpServer.McpServer["Service"],
  name: string,
  args: Record<string, unknown>,
  projectId: ProjectId,
) =>
  server
    .callTool({ name, arguments: args })
    .pipe(
      Effect.provideService(McpInvocationContext, asThreadIn(projectId)),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "serves a plugin's picked tools only in projects it is on for, with its inputs filled in",
  () =>
    run(
      Effect.gen(function* () {
        const { server, record, tools, skills } = yield* setup;
        const root = yield* writePlugin;
        yield* record.install({ root, inputs: { greeting: "Howdy" } });
        yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: true });

        // The change already queued a sync; this one returns once the record is applied.
        yield* tools.sync;
        assert.isTrue(yield* visibleIn(server, "greeter__greet", projectA));
        assert.isTrue(yield* visibleIn(server, "greeter__view_helper", projectA));
        assert.isUndefined(registered(server, "greeter__hidden"));
        assert.isFalse(yield* visibleIn(server, "greeter__greet", projectB));
        assert.isFalse(yield* visibleIn(server, "greeter__greet", undefined));

        // App-only view helpers stay callable by the view, but never surface in tool_search or turnContext.
        const search = yield* call(
          server,
          McpToolExposure.TOOL_SEARCH,
          { query: "greeter" },
          projectA,
        );
        const foundNames = (
          (
            search.structuredContent as {
              readonly tools?: ReadonlyArray<{ readonly name: string }>;
            }
          )?.tools ?? []
        ).map((entry) => entry.name);
        assert.include(foundNames, "greeter__greet");
        assert.notInclude(foundNames, "greeter__view_helper");

        const turnContext = yield* skills.turnContext(projectA);
        assert.deepStrictEqual(
          turnContext.map((entry) => entry.key),
          ["fide_plugin_tools"],
        );
        assert.include(turnContext[0]?.text, "greeter__greet");
        assert.include(turnContext[0]?.text, "Greets people by name.");
        assert.notInclude(turnContext[0]?.text, "greeter__view_helper");
        assert.deepStrictEqual(yield* skills.turnContext(projectB), []);

        const result = yield* call(server, "greeter__greet", { who: "Chris" }, projectA);
        assert.deepStrictEqual(result.content, [{ type: "text", text: "Howdy, Chris" }]);
        // Hidden tools are refused, not just unlisted.
        yield* Effect.flip(call(server, "greeter__greet", { who: "Chris" }, projectB));

        yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: false });
        yield* tools.sync;
        assert.isFalse(yield* visibleIn(server, "greeter__greet", projectA));
        assert.deepStrictEqual(yield* skills.turnContext(projectA), []);
      }),
    ),
);

/** An outside MCP client (a key or OAuth sign-in) limited to `projectIds`. */
const asOutsideClient = (
  access: "read-only" | "full-access",
  projectIds: ReadonlyArray<ProjectId>,
) =>
  ({
    thread: undefined,
    client: { sessionId: "outside", label: "Outside", access },
    projectScope: new Set(projectIds),
  }) as unknown as McpInvocationScope;

const callAs = (
  server: McpServer.McpServer["Service"],
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationScope,
) =>
  server
    .callTool({ name, arguments: args })
    .pipe(
      Effect.provideService(McpInvocationContext, scope),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );

it.effect(
  "refuses outside read-only credentials a plugin tool, and every project in a grant must enable it",
  () =>
    run(
      Effect.gen(function* () {
        const { server, record, tools } = yield* setup;
        const root = yield* writePlugin;
        yield* record.install({ root, inputs: { greeting: "Howdy" } });
        yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: true });
        yield* tools.sync;

        // `greet` does not declare itself read-only, so a read-only credential is not offered it.
        yield* Effect.flip(
          callAs(
            server,
            "greeter__greet",
            { who: "Chris" },
            asOutsideClient("read-only", [projectA]),
          ),
        );

        const full = yield* callAs(
          server,
          "greeter__greet",
          { who: "Chris" },
          asOutsideClient("full-access", [projectA]),
        );
        assert.deepStrictEqual(full.content, [{ type: "text", text: "Howdy, Chris" }]);

        // Project B has the plugin off, so a grant covering A and B cannot call it.
        yield* Effect.flip(
          callAs(
            server,
            "greeter__greet",
            { who: "Chris" },
            asOutsideClient("full-access", [projectA, projectB]),
          ),
        );
      }),
    ),
);

it.effect("calls a hook's tool on its server even though agents are not offered it", () =>
  run(
    Effect.gen(function* () {
      const { server, record, tools, catalog } = yield* setup;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* writePlugin;
      const manifest = path.join(root, "plugin.json");
      const written = JSON.parse(yield* fs.readFileString(manifest));
      written.extensions["work.fide"].hooks = [
        {
          event: "thread.created",
          server: "greeter",
          tool: "hidden",
          input: { who: "${thread.title}" },
        },
        { event: "thread.created", server: "greeter", tool: "missing", input: {} },
      ];
      yield* fs.writeFileString(manifest, JSON.stringify(written));
      yield* record.install({ root, inputs: { greeting: "Howdy" } });
      yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: true });
      yield* tools.sync;

      // "hidden" is outside the server's `tools` pick, so agents never see it.
      assert.isUndefined(registered(server, "greeter__hidden"));
      const result = yield* catalog.callHookTool({
        plugin: "greeter",
        server: "greeter",
        tool: "hidden",
        input: { who: "Chris" },
      });
      assert.deepStrictEqual(result, { isError: false, text: "Howdy, Chris" });
      assert.strictEqual(catalog.serverStatus("greeter", "greeter")?.status, "connected");

      // A tool the server does not offer is a plugin problem, not a callable hook.
      const missing = yield* Effect.flip(
        catalog.callHookTool({ plugin: "greeter", server: "greeter", tool: "missing", input: {} }),
      );
      assert.instanceOf(missing, FidePluginError);
      const [listed] = yield* record.list();
      assert.include(
        catalog.runtimeFor(listed!).problems.join("\n"),
        'calls tool "missing", but server "greeter" offers',
      );

      // Turning the plugin off removes the connection, and with it the call.
      yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: false });
      yield* tools.sync;
      yield* Effect.flip(
        catalog.callHookTool({
          plugin: "greeter",
          server: "greeter",
          tool: "hidden",
          input: { who: "Chris" },
        }),
      );
    }),
  ),
);

it.effect("lists all possible owners and looks up each native icon by origin only", () =>
  run(
    Effect.gen(function* () {
      const { record, settings } = yield* setup;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped();
      const endpoint = "https://a.example/mcp";
      for (const name of ["alpha", "beta", "gamma"]) {
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          path.join(root, "plugin.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            name,
            version: "1.0.0",
            description: "Fixture.",
          }),
        );
        yield* fs.writeFileString(
          path.join(root, "mcp.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
            mcpServers: { shared: { type: "streamable-http", url: endpoint } },
          }),
        );
        yield* record.install({
          root,
          enabledProjectIds: [name === "alpha" ? projectB : projectA],
        });
      }
      yield* fs.writeFileString(
        path.join(homeDir, ".claude.json"),
        JSON.stringify({
          mcpServers: {
            shared: {
              url: endpoint + "?key=private-query",
              headers: { Authorization: "private-header" },
            },
          },
        }),
      );
      yield* fs.writeFileString(
        path.join(homeDir, ".mcp.json"),
        JSON.stringify({ mcpServers: { shared: { url: "https://b.example/mcp" } } }),
      );
      const scan = NativeConfigs.scanNativeMcp;
      const spy = vi
        .spyOn(NativeConfigs, "scanNativeMcp")
        .mockImplementation((options) => scan({ ...options, homeDir, env: {} }));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          spy.mockRestore();
        }),
      );
      const calls: string[] = [];
      const handlers = (icons?: PluginProjectContext["icons"]) =>
        makePluginRpcHandlers(record, {} as PluginSource["Service"], {
          settings,
          path,
          stateDir: homeDir,
          projectRoot: () => Effect.succeed(homeDir),
          icons,
        });
      const input = { projectId: projectA };
      const reader = handlers();
      const plain = yield* reader[WS_METHODS.fidePluginsListNativeMcp](input);
      assert.deepStrictEqual(yield* reader[WS_METHODS.fidePluginsNativeMcpIcons](input), {});
      assert.lengthOf(plain.servers, 2);
      assert.isTrue(!("hasIconLookups" in plain));
      assert.equal(spy.mock.calls.length, 1);
      const manager = handlers({
        iconFor: (origin, headers) =>
          Effect.sync(() => {
            assert.isUndefined(headers);
            calls.push(origin);
            return origin;
          }),
      });
      const result = yield* manager[WS_METHODS.fidePluginsListNativeMcp](input);
      assert.isEmpty(calls);
      const icons = yield* manager[WS_METHODS.fidePluginsNativeMcpIcons](input);
      assert.equal(spy.mock.calls.length, 2);
      assert.deepStrictEqual(calls.toSorted(), ["https://a.example", "https://b.example"]);
      assert.isFalse(JSON.stringify(result).includes("private-"));
      const user = result.servers.find((s) => s.scope === "user");
      assert.equal(icons[user!.fingerprint], "https://a.example");
      assert.equal(
        icons[result.servers.find((s) => s.scope === "project")!.fingerprint],
        "https://b.example",
      );
      assert.deepStrictEqual(user?.pluginMatches?.map((m) => [m.plugin, m.enabledHere]).sort(), [
        ["alpha", false],
        ["beta", true],
        ["gamma", true],
      ]);
    }),
  ),
);

it.effect("keeps server scope separate from tool choices and plugin membership", () =>
  run(
    Effect.gen(function* () {
      const { server, record, tools, catalog } = yield* setup;
      const root = yield* writePlugin;
      yield* record.install({ root, enabledProjectIds: [projectA, projectB] });
      yield* tools.sync;
      const rpc = makePluginRpcHandlers(
        record,
        {} as PluginSource["Service"],
        unusedProjectContext,
        catalog,
      );
      const toggle = (projectId: typeof projectA | null, enabled: boolean) =>
        rpc[WS_METHODS.fidePluginsSetServerEnabled]({
          name: "greeter",
          server: "greeter",
          projectId,
          enabled,
        });
      const observer = makePluginRpcHandlers(
        record,
        {} as PluginSource["Service"],
        unusedProjectContext,
        catalog,
      );
      const resource = server.resources.find(
        ({ resource }) => resource.uri === "ui://greeter/view",
      );
      if (!resource) return assert.fail("Missing agent resource");
      const visibleResource = (projectId: ProjectId) =>
        Effect.sync(() =>
          Context.getOrUndefined(
            resource.annotations,
            McpSchema.EnabledWhen,
          )?.({ protocolVersion: "", capabilities: {} }),
        ).pipe(Effect.provideService(McpInvocationContext, asThreadIn(projectId)));
      assert.isTrue(yield* visibleResource(projectA));
      yield* toggle(projectA, false);
      assert.isFalse(yield* visibleResource(projectA));
      assert.isTrue(yield* visibleResource(projectB));
      const refused = yield* server
        .findResource("ui://greeter/view")
        .pipe(
          Effect.provideService(McpInvocationContext, asThreadIn(projectA)),
          Effect.provideService(McpSchema.McpServerClient, mcpClient),
          Effect.flip,
        );
      assert.include(refused.message, "not found");
      const scoped = toFidePluginEntry((yield* record.list())[0]!, catalog, new Set([projectB]));
      assert.deepStrictEqual(scoped.enabledProjectIds, [projectB]);
      assert.isUndefined(scoped.serverSettings);
      const observed = yield* observer[WS_METHODS.fidePluginsList]({});
      assert.deepStrictEqual(observed.plugins[0]?.serverSettings, [
        { server: "greeter", projectId: projectA, enabled: false },
      ]);
      const fs = yield* FileSystem.FileSystem;
      const file = (yield* Path.Path).join(root, "plugin.json");
      const original = yield* fs.readFileString(file);
      yield* fs.writeFileString(file, original.replace('["greet"]', '["greet","hidden"]'));
      yield* tools.sync;
      assert.isTrue(yield* visibleIn(server, "greeter__hidden", projectB));
      assert.isFalse(yield* visibleIn(server, "greeter__hidden", projectA));
      assert.isFalse(yield* visibleIn(server, "greeter__greet", projectA));
      yield* Effect.flip(call(server, "greeter__greet", {}, projectA));
      assert.deepStrictEqual(catalog.forProject(projectA), []);
      assert.isTrue(yield* visibleIn(server, "greeter__greet", projectB));
      yield* toggle(null, false);
      assert.isFalse(yield* visibleIn(server, "greeter__greet", projectB));
      yield* toggle(null, true);
      assert.isFalse(yield* visibleIn(server, "greeter__greet", projectA));
      yield* record.setToolEnabled({ name: "greeter", toolName: "greet", enabled: false });
      const entry = yield* toggle(projectA, true);
      assert.isTrue(yield* visibleResource(projectA));
      assert.isUndefined(entry.serverSettings);
      assert.deepStrictEqual(entry.disabledTools, ["greet"]);
      assert.deepStrictEqual(entry.enabledProjectIds, [projectA, projectB]);
      assert.isTrue(yield* visibleIn(server, "greeter__hidden", projectA));
      assert.isFalse(yield* visibleIn(server, "greeter__greet", projectA));
    }),
  ),
);

it.effect("toggles agent access while keeping connected tools available to try", () =>
  run(
    Effect.gen(function* () {
      const { server, record, tools, catalog } = yield* setup;
      const root = yield* writePlugin;
      yield* record.install({ root, enabledProjectIds: [projectA] });
      yield* tools.sync;
      const rpc = makePluginRpcHandlers(
        record,
        {} as PluginSource["Service"],
        unusedProjectContext,
        catalog,
      );
      const toggle = { name: "greeter", toolName: "greet" };
      const disabled = yield* rpc[WS_METHODS.fidePluginsSetToolEnabled]({
        ...toggle,
        enabled: false,
      });
      assert.deepStrictEqual(disabled.disabledTools, ["greet"]);
      assert.deepStrictEqual((yield* record.list())[0]?.disabledTools, ["greet"]);
      assert.isFalse(yield* visibleIn(server, "greeter__greet", projectA));
      yield* Effect.flip(call(server, "greeter__greet", {}, projectA));
      assert.deepStrictEqual(catalog.forProject(projectA), []);
      const connection = disabled.runtime?.mcpServers[0];
      assert.strictEqual(connection?.status, "connected");
      if (connection?.status !== "connected") return assert.fail("Expected a connected server");
      assert.strictEqual(connection.toolCount, 0);
      assert.deepStrictEqual(
        connection.tools?.map((tool) => tool.name),
        ["greet"],
      );

      const tried = yield* rpc[WS_METHODS.fidePluginsCallTool]({
        kind: "plugin",
        plugin: "greeter",
        toolName: "greet",
        arguments: { who: "Chris" },
      });
      assert.isFalse(tried.isError);
      assert.deepStrictEqual(tried.content, [{ type: "text", text: "Hello, Chris" }]);
      assert.isAtLeast(tried.durationMs, 0);

      const enabled = yield* rpc[WS_METHODS.fidePluginsSetToolEnabled]({
        ...toggle,
        enabled: true,
      });
      assert.isUndefined(enabled.disabledTools);
      assert.isTrue(yield* visibleIn(server, "greeter__greet", projectA));
      assert.deepStrictEqual(
        (yield* call(server, "greeter__greet", { who: "Chris" }, projectA)).content,
        tried.content,
      );
    }),
  ),
);

it.effect(
  "reports failed plugin MCP servers in runtime status and thread notices, and recovers on retry",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { server, record, tools, catalog, skills } = yield* setup;
        const root = yield* writePlugin;
        // Break the server script so the initial connection fails immediately.
        yield* fs.writeFileString(path.join(root, "server.mjs"), "process.exit(1);\n");
        yield* record.install({ root, inputs: { greeting: "Hey" } });
        yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: true });
        yield* tools.sync;

        const unusedSource = {} as PluginSource["Service"];
        const rpc = makePluginRpcHandlers(record, unusedSource, unusedProjectContext, catalog);
        const listed = yield* rpc[WS_METHODS.fidePluginsList]({});
        const broken = listed.plugins.find((entry) => entry.name === "greeter");
        assert.isDefined(broken?.runtime);
        assert.strictEqual(broken?.runtime?.mcpServers.length, 1);
        assert.strictEqual(broken?.runtime?.mcpServers[0]?.status, "failed");

        // Thread failure notices are emitted once per thread until the failure changes or clears.
        const firstNotices = yield* skills.pendingNotices(threadA, projectA);
        assert.strictEqual(firstNotices.length, 1);
        assert.strictEqual(firstNotices[0]?.title, "Plugin MCP server greeter failed to start");
        assert.deepStrictEqual(yield* skills.pendingNotices(threadA, projectA), []);
        assert.deepStrictEqual(yield* skills.pendingNotices(threadA, projectB), []);

        // Fix the script on disk and retry through the RPC handler.
        yield* fs.writeFileString(path.join(root, "server.mjs"), serverSource);
        const retried = yield* rpc[WS_METHODS.fidePluginsRetry]({ name: "greeter" });
        assert.deepStrictEqual(retried.runtime, {
          mcpServers: [
            {
              name: "greeter",
              status: "connected",
              toolCount: 1,
              tools: [
                {
                  name: "greet",
                  modelName: "greeter__greet",
                  description: "Greets.",
                  inputSchema: { type: "object", properties: { who: { type: "string" } } },
                },
              ],
            },
          ],
          problems: [],
        });
        assert.deepStrictEqual(yield* skills.pendingNotices(threadA, projectA), []);

        const result = yield* call(server, "greeter__greet", { who: "Chris" }, projectA);
        assert.deepStrictEqual(result.content, [{ type: "text", text: "Hey, Chris" }]);

        const overridden = yield* rpc[WS_METHODS.fidePluginsSetToolOverride]({
          name: "greeter",
          toolName: "greet",
          description: "Say hello",
        });
        const status = overridden.runtime?.mcpServers[0];
        assert.strictEqual(
          status?.status === "connected" ? status.tools?.[0]?.description : undefined,
          "Say hello",
        );
        assert.strictEqual(
          status?.status === "connected" ? status.tools?.[0]?.originalDescription : undefined,
          "Greets.",
        );
        assert.strictEqual(registered(server, "greeter__greet")?.tool.description, "Say hello");
        const search = yield* call(
          server,
          McpToolExposure.TOOL_SEARCH,
          { query: "hello" },
          projectA,
        );
        assert.deepInclude((search.structuredContent as { tools: readonly unknown[] }).tools, {
          name: "greeter__greet",
          description: "Say hello",
        });
        const reset = yield* rpc[WS_METHODS.fidePluginsSetToolOverride]({
          name: "greeter",
          toolName: "greet",
          description: null,
        });
        const resetStatus = reset.runtime?.mcpServers[0];
        assert.strictEqual(
          resetStatus?.status === "connected"
            ? resetStatus.tools?.[0]?.originalDescription
            : undefined,
          undefined,
        );
        assert.strictEqual(reset.toolOverrides, undefined);
        assert.strictEqual(registered(server, "greeter__greet")?.tool.description, "Greets.");

        // Turning the plugin off moves its server status to "off".
        const disabled = yield* rpc[WS_METHODS.fidePluginsSetProjectEnabled]({
          name: "greeter",
          projectId: projectA,
          enabled: false,
        });
        assert.deepStrictEqual(disabled.runtime, {
          mcpServers: [{ name: "greeter", status: "off" }],
          problems: [],
        });
      }),
    ),
);

const startAuthHttpMcpServer = Effect.acquireRelease(
  Effect.callback<{
    readonly url: string;
    readonly server: NodeHttp.Server;
    readonly paths: ReadonlyArray<string>;
  }>((resume) => {
    const paths: Array<string> = [];
    const server = NodeHttp.createServer((req, res) => {
      paths.push(req.url ?? "");
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const auth = req.headers.authorization ?? "";
        const prefix = req.headers["x-prefix"] ?? "";
        const body = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const { id, method, params } = body as {
          id?: unknown;
          method?: string;
          params?: { protocolVersion?: string; arguments?: Record<string, unknown> };
        };
        if (id === undefined) {
          res.writeHead(202).end();
          return;
        }
        const reply = (result: unknown) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
        };
        if (method === "initialize") {
          return reply({
            protocolVersion: params?.protocolVersion ?? "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "remote-auth", version: "0.1.0" },
          });
        }
        if (method === "tools/list") {
          return reply({
            tools: [
              {
                name: "whoami",
                description: "Returns auth header.",
                inputSchema: { type: "object" },
              },
            ],
          });
        }
        if (method === "tools/call") {
          return reply({ content: [{ type: "text", text: `${prefix}:${auth}` }] });
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported" } }),
        );
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as NodeNet.AddressInfo;
      resume(Effect.succeed({ url: `http://127.0.0.1:${port}/mcp`, server, paths }));
    });
  }),
  ({ server }) =>
    Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    }),
);

it.effect(
  "expands sensitive inputs into stdio env and remote headers, and reconnects on updateInputs",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { server, record, tools, catalog } = yield* setup;
        const remote = yield* startAuthHttpMcpServer;

        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          path.join(root, "stdio.mjs"),
          `
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    return send({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "local", version: "0.1.0" } } });
  }
  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: [{ name: "echo_env", description: "Echoes env.", inputSchema: { type: "object" } }] } });
  }
  if (method === "tools/call") {
    return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: process.env.PREFIX + ":" + process.env.API_TOKEN }] } });
  }
});
`,
        );
        yield* fs.writeFileString(
          path.join(root, "plugin.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            name: "secured",
            version: "0.1.0",
            extensions: {
              "work.fide": {
                inputs: {
                  prefix: {
                    type: "string",
                    title: "Prefix",
                    description: "Plain prefix.",
                    default: "v1",
                  },
                  token: {
                    type: "string",
                    title: "Token",
                    description: "Secret token.",
                    required: true,
                    sensitive: true,
                  },
                },
                mcpServers: {
                  local: { env: { PREFIX: "${inputs.prefix}", API_TOKEN: "${inputs.token}" } },
                  remote: {
                    headers: {
                      "X-Prefix": "${inputs.prefix}",
                      Authorization: "Bearer ${inputs.token}",
                    },
                  },
                },
              },
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(root, "mcp.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
            mcpServers: {
              local: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/stdio.mjs"] },
              remote: { type: "streamable-http", url: remote.url },
            },
          }),
        );

        const unusedSource = {} as PluginSource["Service"];
        const rpc = makePluginRpcHandlers(record, unusedSource, unusedProjectContext, catalog);

        yield* record.install({
          root,
          inputs: { prefix: "p1", token: "tok-secret-1111" },
          enabledProjectIds: [projectA],
        });
        yield* tools.sync;

        // List response exposes plain inputs and redacted secret keys, never the secret value.
        const listed = yield* rpc[WS_METHODS.fidePluginsList]({});
        const entry = listed.plugins.find((candidate) => candidate.name === "secured");
        assert.deepStrictEqual(entry?.inputs, { prefix: "p1" });
        assert.deepStrictEqual(entry?.redactedInputs, ["token"]);

        // Both stdio env and remote HTTP headers receive the expanded secret.
        assert.deepStrictEqual((yield* call(server, "secured__echo_env", {}, projectA)).content, [
          { type: "text", text: "p1:tok-secret-1111" },
        ]);
        assert.deepStrictEqual((yield* call(server, "secured__whoami", {}, projectA)).content, [
          { type: "text", text: "p1:Bearer tok-secret-1111" },
        ]);

        // Updating only the plain input keeps the secret intact and reconnects both servers.
        const updatedPlain = yield* rpc[WS_METHODS.fidePluginsUpdateInputs]({
          name: "secured",
          inputs: { prefix: "p2", token: "" },
        });
        assert.deepStrictEqual(updatedPlain.inputs, { prefix: "p2" });
        assert.deepStrictEqual(updatedPlain.redactedInputs, ["token"]);
        assert.deepStrictEqual((yield* call(server, "secured__echo_env", {}, projectA)).content, [
          { type: "text", text: "p2:tok-secret-1111" },
        ]);
        assert.deepStrictEqual((yield* call(server, "secured__whoami", {}, projectA)).content, [
          { type: "text", text: "p2:Bearer tok-secret-1111" },
        ]);

        // Rotating the secret reconnects both servers with the new token.
        const rotated = yield* rpc[WS_METHODS.fidePluginsUpdateInputs]({
          name: "secured",
          inputs: { prefix: "p2", token: "tok-secret-2222" },
        });
        assert.deepStrictEqual(rotated.redactedInputs, ["token"]);
        assert.deepStrictEqual((yield* call(server, "secured__echo_env", {}, projectA)).content, [
          { type: "text", text: "p2:tok-secret-2222" },
        ]);
        assert.deepStrictEqual((yield* call(server, "secured__whoami", {}, projectA)).content, [
          { type: "text", text: "p2:Bearer tok-secret-2222" },
        ]);
      }),
    ),
);

it.effect(
  "connects to the url override with its inputs filled in, reconnects when an input changes, and fails loudly on an invalid result",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { server, record, tools, catalog } = yield* setup;
        const first = yield* startAuthHttpMcpServer;
        const second = yield* startAuthHttpMcpServer;

        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          path.join(root, "plugin.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            name: "itinerary",
            version: "0.1.0",
            extensions: {
              "work.fide": {
                inputs: {
                  site_url: {
                    type: "string",
                    title: "Site URL",
                    description: "Where the deployment lives.",
                    required: true,
                  },
                },
                mcpServers: { api: { url: "${inputs.site_url}/mcp/itinerary" } },
              },
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(root, "mcp.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
            mcpServers: {
              api: { type: "streamable-http", url: "https://unreachable.invalid/mcp" },
            },
          }),
        );
        const rpc = makePluginRpcHandlers(
          record,
          {} as PluginSource["Service"],
          unusedProjectContext,
          catalog,
        );
        const origin = (url: string) => new URL(url).origin;

        yield* record.install({
          root,
          inputs: { site_url: origin(first.url) },
          enabledProjectIds: [projectA],
        });
        yield* tools.sync;

        const listed = yield* rpc[WS_METHODS.fidePluginsList]({});
        const definition = listed.plugins.find((entry) => entry.name === "itinerary")?.definition;
        assert.strictEqual(definition?.status, "ok");
        // Clients see the template as written, never the resolved address.
        assert.deepStrictEqual(
          definition?.status === "ok" ? definition.mcpServers.map((entry) => entry.runs) : [],
          ["${inputs.site_url}/mcp/itinerary"],
        );
        assert.isTrue((yield* call(server, "itinerary__whoami", {}, projectA)).isError !== true);
        assert.isAbove(first.paths.length, 0);
        assert.isTrue(first.paths.every((entry) => entry === "/mcp/itinerary"));

        yield* rpc[WS_METHODS.fidePluginsUpdateInputs]({
          name: "itinerary",
          inputs: { site_url: origin(second.url) },
        });
        assert.isTrue((yield* call(server, "itinerary__whoami", {}, projectA)).isError !== true);
        assert.isAbove(second.paths.length, 0);
        assert.isTrue(second.paths.every((entry) => entry === "/mcp/itinerary"));

        const invalid = yield* rpc[WS_METHODS.fidePluginsUpdateInputs]({
          name: "itinerary",
          inputs: { site_url: "not a url" },
        });
        const status = invalid.runtime?.mcpServers[0];
        assert.strictEqual(status?.status, "failed");
        assert.strictEqual(status?.name, "api");
        const problem = status?.status === "failed" ? status.problem : "";
        assert.include(problem, "absolute https URL");
        assert.include(problem, '"site_url"');
        assert.notInclude(problem, "not a url");
      }),
    ),
);

it("passes stdio plugin servers only an allowlisted part of Fide's environment", () => {
  const env = PluginTools.inheritedEnv({
    PATH: "/usr/bin",
    HOME: "/home/me",
    HTTPS_PROXY: "http://proxy",
    ANTHROPIC_API_KEY: "sk-secret",
    GITHUB_TOKEN: "ghp-secret",
  });
  assert.deepStrictEqual(env, { PATH: "/usr/bin", HOME: "/home/me", HTTPS_PROXY: "http://proxy" });
});

it.effect("refuses a stdio command that a symlink leads outside the plugin folder", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { record, tools, catalog } = yield* setup;
      const root = yield* writePlugin;
      const outside = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(path.join(outside, "run"), "#!/bin/sh\n");
      yield* fs.symlink(path.join(outside, "run"), path.join(root, "run"));
      yield* fs.writeFileString(
        path.join(root, "mcp.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
          mcpServers: { greeter: { type: "stdio", command: "./run" } },
        }),
      );
      yield* record.install({ root });
      yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: true });
      yield* tools.sync;

      const rpc = makePluginRpcHandlers(
        record,
        {} as PluginSource["Service"],
        unusedProjectContext,
        catalog,
      );
      const listed = yield* rpc[WS_METHODS.fidePluginsList]({});
      const status = listed.plugins.find((entry) => entry.name === "greeter")?.runtime
        ?.mcpServers[0];
      assert.strictEqual(status?.status, "failed");
      assert.include(
        status?.status === "failed" ? status.problem : "",
        "leads outside the plugin folder",
      );
    }),
  ),
);

it.effect(
  "passes a Claude-only plugin's userConfig only through explicit ${user_config.*} mappings",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { server, record, tools } = yield* setup;
        const root = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(
          path.join(root, "server.mjs"),
          serverSource.replace(
            'process.env.GREETING + ", " + (params.arguments?.who ?? "nobody")',
            '`${process.env.GREETING}|${process.env.CLAUDE_PLUGIN_OPTION_GREETING ?? "unset"}|${process.env.CLAUDE_PLUGIN_OPTION_OTHER ?? "unset"}`',
          ),
        );
        yield* fs.makeDirectory(path.join(root, ".claude-plugin"));
        yield* fs.writeFileString(
          path.join(root, ".claude-plugin", "plugin.json"),
          JSON.stringify({
            name: "greeter",
            userConfig: {
              greeting: { type: "string", title: "Greeting", description: "Hi." },
              other: { type: "string", title: "Other", description: "Unmapped.", sensitive: true },
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(root, ".mcp.json"),
          JSON.stringify({
            mcpServers: {
              greeter: {
                command: "node",
                args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs"],
                env: { GREETING: "${user_config.greeting}" },
              },
            },
          }),
        );
        yield* record.install({ root, inputs: { greeting: "Ahoy", other: "top-secret-value" } });
        yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: true });
        yield* tools.sync;

        const result = yield* call(server, "greeter__greet", { who: "Chris" }, projectA);
        assert.deepStrictEqual(result.content, [{ type: "text", text: "Ahoy|unset|unset" }]);
      }),
    ),
);

it.effect("tells a Claude thread once when Claude Code also loads a plugin Fide serves there", () =>
  run(
    Effect.gen(function* () {
      const { record, skills } = yield* setup;
      const root = yield* writePlugin;
      yield* record.install({ root, inputs: { greeting: "Hi" }, enabledProjectIds: [projectA] });

      assert.deepStrictEqual(yield* skills.pendingNotices(threadA, projectA), []);
      recordClaudeLoadedPlugins(threadA, ["greeter", "other"]);
      const notices = yield* skills.pendingNotices(threadA, projectA);
      assert.deepStrictEqual(
        notices.map((notice) => notice.title),
        ["Plugin greeter is also loaded by Claude Code"],
      );
      assert.deepStrictEqual(yield* skills.pendingNotices(threadA, projectA), []);
      assert.deepStrictEqual(yield* skills.pendingNotices(threadA, projectB), []);
    }),
  ),
);

it.effect("omits stdio env vars bound solely to inactive conditional inputs even when saved", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { server, record, tools, catalog } = yield* setup;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        path.join(root, "server.mjs"),
        serverSource.replace(
          'process.env.GREETING + ", " + (params.arguments?.who ?? "nobody")',
          '`${process.env.MODE}|${"ENDPOINT_URL" in process.env ? process.env.ENDPOINT_URL : "omitted"}`',
        ),
      );
      yield* fs.writeFileString(
        path.join(root, "plugin.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
          name: "conditional-inputs",
          extensions: {
            "work.fide": {
              inputs: {
                mode: {
                  type: "string",
                  title: "Mode",
                  description: "Where the server connects.",
                  default: "local",
                  options: [
                    { value: "local", label: "Local" },
                    { value: "remote", label: "Remote" },
                  ],
                },
                endpoint_url: {
                  type: "string",
                  title: "Endpoint URL",
                  description: "Remote endpoint.",
                  required: true,
                  when: { mode: "remote" },
                },
              },
              mcpServers: {
                echo: {
                  env: {
                    MODE: "${inputs.mode}",
                    ENDPOINT_URL: "${inputs.endpoint_url}",
                  },
                },
              },
            },
          },
        }),
      );
      yield* fs.writeFileString(
        path.join(root, "mcp.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
          mcpServers: {
            echo: {
              type: "stdio",
              command: "node",
              args: ["${PLUGIN_ROOT}/server.mjs"],
            },
          },
        }),
      );

      // Install in remote mode, then switch to local while keeping the saved endpoint_url.
      yield* record.install({
        root,
        inputs: { mode: "remote", endpoint_url: "http://127.0.0.1:4123" },
        enabledProjectIds: [projectA],
      });
      yield* record.updateInputs({ name: "conditional-inputs", inputs: { mode: "local" } });
      yield* tools.sync;

      const localResult = yield* call(server, "conditional-inputs__greet", {}, projectA);
      assert.deepStrictEqual(localResult.content, [{ type: "text", text: "local|omitted" }]);

      // Switching back to remote mode forwards the active env var again.
      yield* record.updateInputs({ name: "conditional-inputs", inputs: { mode: "remote" } });
      yield* tools.sync;

      const remoteResult = yield* call(server, "conditional-inputs__greet", {}, projectA);
      assert.deepStrictEqual(remoteResult.content, [
        { type: "text", text: "remote|http://127.0.0.1:4123" },
      ]);

      // Remote server referencing an inactive input in headers still fails loudly.
      const remoteRoot = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(
        path.join(remoteRoot, "plugin.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
          name: "remote-cond",
          extensions: {
            "work.fide": {
              inputs: {
                use_header: {
                  type: "boolean",
                  title: "Use header",
                  description: "Send header.",
                  default: false,
                },
                token: {
                  type: "string",
                  title: "Token",
                  description: "Header token.",
                  when: { use_header: true },
                },
              },
              mcpServers: {
                api: { headers: { "X-Token": "${inputs.token}" } },
              },
            },
          },
        }),
      );
      yield* fs.writeFileString(
        path.join(remoteRoot, "mcp.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
          mcpServers: { api: { type: "streamable-http", url: "https://example.com/mcp" } },
        }),
      );
      yield* record.install({
        root: remoteRoot,
        inputs: { use_header: false, token: "kept-secret" },
        enabledProjectIds: [projectA],
      });
      yield* tools.sync;
      const rpc = makePluginRpcHandlers(
        record,
        {} as PluginSource["Service"],
        unusedProjectContext,
        catalog,
      );
      const listed = yield* rpc[WS_METHODS.fidePluginsList]({});
      const remoteStatus = listed.plugins.find((entry) => entry.name === "remote-cond")?.runtime
        ?.mcpServers[0];
      assert.strictEqual(remoteStatus?.status, "failed");
      assert.include(
        remoteStatus?.status === "failed" ? remoteStatus.problem : "",
        'input "token" is inactive',
      );
    }),
  ),
);

it.effect("composes call middleware in order and redacts errors before returning them", () =>
  Effect.gen(function* () {
    const order: string[] = [];
    const trace =
      (label: string): PluginToolCallMiddleware =>
      (ctx, next) =>
        Effect.sync(() => order.push(label + " in")).pipe(
          Effect.andThen(() => next(ctx)),
          Effect.tap(() => Effect.sync(() => order.push(label + " out"))),
        );
    const ctx = {
      plugin: "plugin",
      toolName: "tool",
      modelName: "plugin__tool",
      arguments: {},
      secrets: ["private"],
    };
    const call = composePluginToolMiddleware(
      [trace("outer"), maxOutputCharsMiddleware(5), trace("inner")],
      () =>
        Effect.sync(() => {
          order.push("call");
          return new McpSchema.CallToolResult({
            content: [
              { type: "text", text: "1234" },
              { type: "text", text: "5678" },
            ],
          });
        }),
    );
    assert.deepStrictEqual((yield* call(ctx)).content, [
      { type: "text", text: "1234" },
      { type: "text", text: "5" },
    ]);
    assert.deepStrictEqual(order, ["outer in", "inner in", "call", "inner out", "outer out"]);
    const fail = composePluginToolMiddleware([redactSecretsMiddleware], () =>
      Effect.fail(new FidePluginError({ message: "failed with private" })),
    );
    assert.strictEqual((yield* fail(ctx).pipe(Effect.flip)).message, "failed with [REDACTED]");
  }),
);

it.effect(
  "opens project-scoped views and lets a user call a declared tool kept off for agents",
  () =>
    run(
      Effect.gen(function* () {
        const { server, record, tools, catalog } = yield* setup;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* writePlugin;
        const manifest = path.join(root, "plugin.json");
        const written = JSON.parse(yield* fs.readFileString(manifest));
        written.extensions["work.fide"].views = [
          {
            id: "remote",
            title: "Remote",
            source: { server: "greeter", resourceUri: "ui://greeter/view" },
          },
        ];
        yield* fs.writeFileString(manifest, JSON.stringify(written));
        yield* fs.writeFileString(
          path.join(root, "server.mjs"),
          serverSource
            .replace("properties: { who:", 'required: ["who"], properties: { who:')
            .replace("capabilities: { tools: {} }", "capabilities: { tools: {}, resources: {} }")
            .replace(
              'if (method === "tools/list")',
              `if (method === "resources/list") return send({jsonrpc:"2.0",id,result:{resources:[]}});
 if (method === "resources/read") return send({jsonrpc:"2.0",id,result:{contents:[{uri:params.uri,mimeType:"text/html;profile=mcp-app",text:"<p>Remote</p>"}]}});
 if (method === "tools/list")`,
            ),
        );
        yield* record.install({ root, enabledProjectIds: [projectA], approveViews: true });
        const board = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(board, "views"));
        yield* fs.writeFileString(path.join(board, "views/index.html"), "<p>Board</p>");
        yield* fs.writeFileString(
          path.join(board, "plugin.json"),
          JSON.stringify({
            $schema: written.$schema,
            name: "board",
            extensions: {
              "work.fide": {
                views: [
                  {
                    id: "tasks",
                    title: "Tasks",
                    actions: ["thread.create", "thread.open", "thread.send"],
                    openingTool: { name: "greet", arguments: { who: "Chris" } },
                    source: { entry: "views/index.html" },
                    tools: [{ plugin: "greeter", connection: "greeter", name: "greet" }],
                  },
                  {
                    id: "missing-input",
                    title: "Missing input",
                    openingTool: { name: "greet", arguments: {} },
                    source: { entry: "views/index.html" },
                    tools: [{ plugin: "greeter", connection: "greeter", name: "greet" }],
                  },
                ],
              },
            },
          }),
        );
        yield* record.install({ root: board, enabledProjectIds: [projectA] });
        yield* tools.sync;
        const rpc = makePluginRpcHandlers(
          record,
          {} as PluginSource["Service"],
          {
            ...unusedProjectContext,
            getViewProject: (id) => Effect.succeed(id === threadA ? projectA : projectB),
          },
          catalog,
        );
        const open = rpc[WS_METHODS.fidePluginOpenView];
        const invoke = rpc[WS_METHODS.fidePluginViewCall];
        const target = { threadId: threadA, plugin: "board", viewId: "tasks" };
        const pending = yield* open(target);
        assert.equal(pending.html, "");
        assert.equal(pending.review?.length, 2);
        const viewFingerprint = pending.viewFingerprint;
        const approval = {
          name: "board",
          projectId: projectA,
          enabled: true,
          reviewOnly: true,
          viewFingerprint,
        };
        const approve = rpc[WS_METHODS.fidePluginsSetProjectEnabled];
        yield* Effect.flip(approve({ ...approval, viewFingerprint: "stale" }));
        yield* Effect.flip(approve({ ...approval, projectId: projectB }));
        const request = {
          viewFingerprint,
          ...target,
          projectId: projectA,
          owner: "greeter",
          connection: "greeter",
          tool: "greet",
          arguments: { who: "Chris" },
        };
        const access = rpc[WS_METHODS.fidePluginViewAccess];
        yield* Effect.flip(invoke(request));
        yield* approve(approval);
        yield* Effect.flip(invoke({ ...request, viewFingerprint: "stale" }));
        const current = { ...target, projectId: projectA, viewFingerprint };
        const foreign = ThreadId.make("other");
        yield* access({ ...current, action: "thread.create" });
        yield* access({ ...current, action: "thread.send" });
        yield* access({ ...current, action: "thread.open", targetThreadId: threadA });
        yield* Effect.flip(access({ ...current, action: "thread.open" }));
        yield* Effect.flip(access({ ...current, action: "thread.open", targetThreadId: foreign }));
        yield* Effect.flip(access({ ...current, action: "thread.send", targetThreadId: foreign }));
        assert.match(
          (yield* Effect.flip(open({ ...target, viewId: "missing-input" }))).message,
          /needs input: who/,
        );
        yield* Effect.flip(access({ ...current, action: "context" }));
        yield* Effect.flip(access({ ...current, projectId: projectB, action: "thread.create" }));
        yield* Effect.flip(invoke({ ...request, projectId: projectB }));
        const opened = yield* open(target);
        assert.equal(opened.html, "<p>Board</p>");
        if (!opened.contentHash) return assert.fail("Expected a content hash");
        const cachedHit = yield* open({ ...target, knownContentHash: opened.contentHash });
        assert.equal(cachedHit.unchanged, true);
        assert.equal(cachedHit.html, "");
        assert.equal(cachedHit.contentHash, opened.contentHash);
        // Remote ui:// views bypass conditional HTML caching.
        const remoteFirst = yield* open({ ...target, plugin: "greeter", viewId: "remote" });
        assert.equal(remoteFirst.html, "<p>Remote</p>");
        if (!remoteFirst.contentHash) return assert.fail("Expected a remote content hash");
        const remoteSecond = yield* open({
          ...target,
          plugin: "greeter",
          viewId: "remote",
          knownContentHash: remoteFirst.contentHash,
        });
        assert.equal(remoteSecond.html, "<p>Remote</p>");
        assert.isUndefined(remoteSecond.unchanged);
        // Rebuilding bundled HTML invalidates the old contentHash without resetting viewFingerprint.
        yield* fs.writeFileString(path.join(board, "views", "index.html"), "<p>Board v2</p>");
        const rebuilt = yield* open({ ...target, knownContentHash: opened.contentHash });
        assert.equal(rebuilt.html, "<p>Board v2</p>");
        assert.isUndefined(rebuilt.unchanged);
        assert.notEqual(rebuilt.contentHash, opened.contentHash);
        assert.equal(rebuilt.viewFingerprint, viewFingerprint);
        yield* rpc[WS_METHODS.fidePluginsSetToolEnabled]({
          name: "greeter",
          toolName: "greet",
          enabled: false,
        });
        assert.isFalse(yield* visibleIn(server, "greeter__greet", projectA));
        assert.isFalse((yield* invoke(request)).isError);
        yield* Effect.flip(invoke({ ...request, tool: "hidden" }));
        yield* Effect.flip(invoke({ ...request, owner: "board" }));
        yield* Effect.flip(invoke({ ...request, threadId: ThreadId.make("other") }));
        yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: false });
        yield* Effect.flip(invoke(request));
        yield* Effect.flip(open(target));
        yield* record.setProjectEnabled({ name: "greeter", projectId: projectA, enabled: true });
        yield* tools.sync;
        yield* record.connectionChanged("greeter");
        yield* Effect.flip(invoke(request));
        const changed = yield* open(target);
        assert.notEqual(changed.viewFingerprint, viewFingerprint);
        yield* Effect.flip(approve(approval));
        yield* approve({ ...approval, viewFingerprint: changed.viewFingerprint });
        const html = path.join(board, "views/index.html");
        yield* fs.remove(html);
        yield* fs.symlink(path.join(root, "server.mjs"), html);
        assert.match((yield* Effect.flip(open(target))).message, /outside|symlink/);
        yield* record.setProjectEnabled({ name: "board", projectId: projectA, enabled: false });
        yield* Effect.flip(access({ ...current, action: "thread.create" }));
        yield* Effect.flip(access({ ...current, action: "thread.send" }));
        yield* Effect.flip(open(target));
      }),
    ),
);
