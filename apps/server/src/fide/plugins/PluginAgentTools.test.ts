import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type AuthMcpClientAccess, EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../../config.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as PluginAgentTools from "./PluginAgentTools.ts";
import { PluginAgentToolkit, layerHandlers } from "./PluginAgentTools.ts";
import { PluginRecord } from "./PluginRecord.ts";
import { PluginSource } from "./PluginSource.ts";
import { PluginToolCatalog } from "./PluginTools.ts";

const projectA = ProjectId.make("project-a");

const writeVault = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(
    path.join(root, "plugin.json"),
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: "vault",
      extensions: {
        "work.fide": {
          inputs: {
            region: { type: "string", title: "Region", description: "Region.", default: "us" },
            api_key: {
              type: "string",
              title: "API Key",
              description: "Key.",
              required: true,
              sensitive: true,
            },
          },
        },
      },
    }),
  );
  return root;
});

const toolkitAs = (access: AuthMcpClientAccess, base: string) =>
  Effect.gen(function* () {
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        requestNamespace: "client:session-1",
        thread: undefined,
        client: { sessionId: "session-1", label: "Agent", access },
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({}),
      Layer.mock(PluginSource)({}),
      PluginToolCatalog.layer,
    ).pipe(
      Layer.provideMerge(PluginRecord.layer),
      Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
      Layer.provide(NodeServices.layer),
    );
    const toolkit = yield* PluginAgentToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(layerHandlers).pipe(Layer.provide(dependencies)),
      ),
    );
    return { toolkit, dependencies };
  });

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "lets a full-access agent install without secrets, toggle, and uninstall, and refuses secret values",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const base = yield* fs.makeTempDirectoryScoped();
        const root = yield* writeVault;
        const { toolkit, dependencies } = yield* toolkitAs("full-access", base);
        const call = (name: Parameters<typeof toolkit.handle>[0], params: unknown) =>
          toolkit.handle(name, params as never).pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.map((results) => results.at(-1)?.result as unknown),
            Effect.provide(dependencies),
          );

        const refused = (yield* call("fide_plugin_install", {
          install: { root },
          inputs: { api_key: "sk-secret-1234" },
        })) as { message?: string };
        assert.include(refused.message ?? "", "is secret");

        const installed = (yield* call("fide_plugin_install", {
          install: { root },
          inputs: { region: "eu" },
          enabledProjectIds: [projectA],
        })) as { name: string; inputs: unknown; redactedInputs: unknown };
        assert.strictEqual(installed.name, "vault");
        assert.deepStrictEqual(installed.inputs, { region: "eu" });
        assert.deepStrictEqual(installed.redactedInputs, []);

        const listed = (yield* call("fide_plugin_list", {})) as {
          plugins: ReadonlyArray<{ name: string; enabledProjectIds: unknown }>;
        };
        assert.deepStrictEqual(
          listed.plugins.map((plugin) => plugin.name),
          ["vault"],
        );

        const off = (yield* call("fide_plugin_set_enabled", {
          name: "vault",
          projectId: projectA,
          enabled: false,
        })) as { enabledProjectIds: unknown };
        assert.deepStrictEqual(off.enabledProjectIds, []);

        assert.deepStrictEqual(yield* call("fide_plugin_uninstall", { name: "vault" }), {
          name: "vault",
        });
      }),
    ),
);

it.effect("refuses plugin changes from an agent without full access, but lets it list", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const root = yield* writeVault;
      const { toolkit, dependencies } = yield* toolkitAs("approval-required", base);
      const call = (name: Parameters<typeof toolkit.handle>[0], params: unknown) =>
        toolkit.handle(name, params as never).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((results) => results.at(-1)?.result as unknown),
          Effect.provide(dependencies),
        );

      const install = (yield* call("fide_plugin_install", { install: { root } })) as {
        code?: string;
      };
      assert.strictEqual(install.code, "capability_denied");
      const listed = (yield* call("fide_plugin_list", {})) as { plugins: ReadonlyArray<unknown> };
      assert.deepStrictEqual(listed.plugins, []);
    }),
  ),
);

it.effect("registers every plugin tool through McpHttpServer.toolkitRegistration with valid MCP object schemas", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const context = yield* Layer.build(
        PluginAgentTools.layer(McpHttpServer.toolkitRegistration).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(Layer.mock(ThreadManagement.ThreadManagementService)({})),
          Layer.provideMerge(Layer.mock(PluginSource)({})),
          Layer.provideMerge(PluginRecord.layer),
          Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
          Layer.provide(NodeServices.layer),
        ),
      );
      const server = Context.get(context, McpServer.McpServer);
      const registered = server.tools.map(({ tool }) => ({
        name: tool.name,
        type: tool.inputSchema.type,
      }));
      assert.deepStrictEqual(
        registered.map((tool) => tool.name).toSorted(),
        [
          "fide_plugin_install",
          "fide_plugin_list",
          "fide_plugin_prepare",
          "fide_plugin_set_enabled",
          "fide_plugin_uninstall",
        ],
      );
      for (const tool of registered) {
        assert.strictEqual(tool.type, "object", `${tool.name} inputSchema must have type "object"`);
      }

      const listed = yield* server.callTool({ name: "fide_plugin_list", arguments: {} }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment"),
          requestNamespace: "client:session-1",
          thread: undefined,
          client: { sessionId: "session-1", label: "Agent", access: "full-access" },
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
        }),
        Effect.provideService(
          McpSchema.McpServerClient,
          McpSchema.McpServerClient.of({
            clientId: 1,
            protocolVersion: "2025-11-25",
            clientCapabilities: {},
            clientInfo: { name: "plugin-agent-tools-test", version: "1" },
            initializePayload: {
              protocolVersion: "2025-11-25",
              capabilities: {},
              clientInfo: { name: "plugin-agent-tools-test", version: "1" },
            },
            getClient: Effect.die("unused"),
          }),
        ),
      );
      assert.strictEqual(listed.isError, false);
      assert.deepStrictEqual(listed.structuredContent, { plugins: [] });
    }),
  ),
);
