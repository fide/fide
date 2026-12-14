import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  type FidePluginConnectionDependency,
  type McpServerConfig,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import { resolveAgentTools } from "../../mcp/resolveAgentTools.ts";
import * as FideDatabase from "../persistence/FideDatabase.ts";
import { checkConnectionDrift } from "./PluginConnectionDrift.ts";
import { PluginConnections } from "./PluginConnections.ts";
import { readPluginFolder } from "./PluginManifest.ts";
import { PluginRecord } from "./PluginRecord.ts";

const projectA = ProjectId.make("project-a");
const pluginSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

const httpServer = (url: string, enabled = true): McpServerConfig => ({
  enabled,
  transport: { type: "http", url, headers: [] },
});

const makeServices = (base: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      Layer.mergeAll(PluginConnections.layer, PluginRecord.layer).pipe(
        Layer.provideMerge(FideDatabase.layer),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    return {
      connections: Context.get(context, PluginConnections),
      record: Context.get(context, PluginRecord),
    };
  });

it.layer(NodeServices.layer)("PluginConnections", (it) => {
  it.effect(
    "keeps two standalone accounts at the same URL distinct across restarts and rotates IDs on replacement",
    () =>
      Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      const { connections } = yield* makeServices(base);

      const sharedUrl = "https://mcp.linear.app/mcp";
      const standaloneServers = {
        "linear-work": httpServer(sharedUrl, false),
        "linear-personal": httpServer(sharedUrl, false),
      };

      const first = yield* connections.reconcile({
        standaloneServers,
        plugins: [],
        standaloneOAuth: {
          "linear-work": { state: "connected", accountLabel: "chris@work.example" },
          "linear-personal": { state: "connected" },
        },
      });
      assert.equal(first.length, 2);
      const work = first.find((c) => c.serverName === "linear-work")!;
      const personal = first.find((c) => c.serverName === "linear-personal")!;
      assert.notEqual(work.id, personal.id);
      assert.equal(work.accountLabel, "chris@work.example");
      assert.isUndefined(personal.accountLabel);
      assert.equal(work.agentEnabled, false);

      // Bind a plugin dependency to linear-work.
      yield* connections.bind({
        projectId: projectA,
        plugin: "tasks",
        dependencyId: "linear",
        connectionId: work.id,
        approvedTools: ["list_issues"],
      });

      // Reopen database (simulating restart) + ordinary token refresh preserves stable opaque IDs.
      const reopened = (yield* makeServices(base)).connections;
      const afterRestart = yield* reopened.reconcile({
        standaloneServers,
        plugins: [],
        standaloneOAuth: {
          "linear-work": { state: "connected", accountLabel: "chris@work.example" },
          "linear-personal": { state: "connected" },
        },
      });
      assert.equal(afterRestart.find((c) => c.serverName === "linear-work")?.id, work.id);
      assert.equal(afterRestart.find((c) => c.serverName === "linear-personal")?.id, personal.id);
      const resolved = yield* reopened.resolveBinding({
        projectId: projectA,
        plugin: "tasks",
        dependencyId: "linear",
        liveConnections: afterRestart,
      });
      assert.equal(resolved?.connection.id, work.id);

      // Replacing linear-work with a different URL rotates its opaque ID and invalidates old grants.
      const afterReplace = yield* reopened.reconcile({
        standaloneServers: {
          "linear-work": httpServer("https://mcp.other.example/mcp", false),
          "linear-personal": httpServer(sharedUrl, false),
        },
        plugins: [],
      });
      const replacedWork = afterReplace.find((c) => c.serverName === "linear-work")!;
      assert.notEqual(replacedWork.id, work.id);
      const stale = yield* reopened.resolveBinding({
        projectId: projectA,
        plugin: "tasks",
        dependencyId: "linear",
        liveConnections: afterReplace,
      });
      assert.isNull(stale);
    }),
  );

  it.effect(
    "validates external connection dependencies in plugin.json and rejects conflicts or unknown tools",
    () =>
      Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(root, "views"), { recursive: true });
      yield* fs.writeFileString(path.join(root, "views", "index.html"), "<p>Board</p>");

      yield* fs.writeFileString(
        path.join(root, "plugin.json"),
        JSON.stringify({
          $schema: pluginSchema,
          name: "tasks",
          extensions: {
            "work.fide": {
              connections: [
                {
                  id: "linear",
                  title: "Linear",
                  suggestedServer: { name: "linear", url: "https://mcp.linear.app/mcp" },
                  tools: [
                    { name: "list_issues" },
                    { name: "update_issue", optional: true },
                  ],
                },
              ],
              views: [
                {
                  id: "board",
                  title: "Board",
                  source: { entry: "views/index.html" },
                  tools: [{ connection: "linear", name: "list_issues" }],
                },
              ],
              hooks: [
                {
                  event: "thread.settled",
                  server: "linear",
                  tool: "update_issue",
                  input: { summary: "${reply.text}" },
                },
              ],
            },
          },
        }),
      );

      const parsed = yield* readPluginFolder(root);
      assert.equal(parsed.connections?.length, 1);
      assert.equal(parsed.connections?.[0]?.id, "linear");
      assert.equal(parsed.views?.length, 1);
      assert.equal(parsed.hooks.length, 1);

      // Undeclared tool on external dependency must fail validation.
      yield* fs.writeFileString(
        path.join(root, "plugin.json"),
        JSON.stringify({
          $schema: pluginSchema,
          name: "tasks",
          extensions: {
            "work.fide": {
              connections: [{ id: "linear", tools: [{ name: "list_issues" }] }],
              views: [
                {
                  id: "board",
                  title: "Board",
                  source: { entry: "views/index.html" },
                  tools: [{ connection: "linear", name: "delete_issue" }],
                },
              ],
            },
          },
        }),
      );
      const err = yield* Effect.flip(readPluginFolder(root));
      assert.match(err.problem, /delete_issue/);
    }),
  );
});

it("detects required tool drift, optional degradation, and schema mismatches without auto-granting", () => {
  const dependency: FidePluginConnectionDependency = {
    id: "linear",
    tools: [
      {
        name: "list_issues",
        inputSchema: {
          required: ["teamId"],
          properties: { teamId: { type: "string" } },
        },
      },
      { name: "archive_issue", optional: true },
    ],
  };

  const ok = checkConnectionDrift(dependency, [
    {
      name: "list_issues",
      inputSchema: { required: ["teamId"], properties: { teamId: { type: "string" } } },
    },
    { name: "archive_issue", inputSchema: { properties: {} } },
    { name: "delete_everything", inputSchema: { properties: {} } },
  ]);
  assert.equal(ok.status, "ok");

  const degraded = checkConnectionDrift(dependency, [
    {
      name: "list_issues",
      inputSchema: { required: ["teamId"], properties: { teamId: { type: "string" } } },
    },
  ]);
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.issues[0]?.tool, "archive_issue");

  const blocked = checkConnectionDrift(dependency, [
    {
      name: "list_issues",
      inputSchema: { required: ["teamId"], properties: { teamId: { type: "number" } } },
    },
  ]);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.issues[0]?.kind, "schema-mismatch");
});

it("withholds disabled and restricted standalone servers from agent sessions", () => {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      linear: httpServer("https://mcp.linear.app/mcp", false),
      github: httpServer("https://mcp.github.example/mcp", true),
      slack: httpServer("https://mcp.slack.example/mcp", true),
    },
  };
  const resolved = resolveAgentTools(settings, projectA, undefined, new Set(["github"]));
  assert.deepEqual(
    resolved.servers.map((server) => server.name),
    ["slack"],
  );
});
