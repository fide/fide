// @effect-diagnostics nodeBuiltinImport:off -- Creates temp fixtures and symlinks for sandboxed inspection tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import {
  callStandaloneMcpTool,
  callNativeMcpTool,
  inspectNativeMcpServer,
  createSkill,
  deleteSkill,
  inspectStandaloneMcpServer,
  listPluginFiles,
  readInspectableFile,
  writeSkillFile,
} from "./PluginInspect.ts";
import { PluginRecord } from "./PluginRecord.ts";
import { makePluginRpcHandlers, type PluginProjectContext } from "./PluginRpc.ts";

const mcpEchoServer = `
import { createInterface } from "node:readline";
const tools = [
  {
    name: "roll_die",
    description: "Roll an N-sided die.",
    inputSchema: {
      type: "object",
      properties: { sides: { type: "number", description: "Sides on the die." } },
      required: ["sides"],
    },
  },
];
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "dice-standalone", version: "1.0.0" },
      },
    });
  }
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
  if (method === "tools/call") {
    const text = String(params.arguments.sides);
    return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported" } });
});
`;

const fakeSettingsService = (settings: ServerSettings): ServerSettingsService["Service"] =>
  ({
    getSettings: Effect.succeed(settings),
  }) as unknown as ServerSettingsService["Service"];

it.effect(
  "lists and reads plugin files while skipping secrets, node_modules, and symlink escapes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped();
      const pluginRoot = yield* fs.makeTempDirectoryScoped();
      const outsideFile = path.join(base, "outside.txt");
      yield* fs.writeFileString(outsideFile, "secret outside");

      yield* fs.writeFileString(
        path.join(pluginRoot, "plugin.json"),
        JSON.stringify({
          $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
          name: "demo",
          version: "0.1.0",
          description: "Demo plugin.",
        }),
      );
      yield* fs.makeDirectory(path.join(pluginRoot, "servers"), { recursive: true });
      yield* fs.writeFileString(
        path.join(pluginRoot, "servers", "demo.mjs"),
        "console.log('hi');\n",
      );
      yield* fs.writeFileString(path.join(pluginRoot, ".env"), "SECRET=nope\n");
      yield* fs.makeDirectory(path.join(pluginRoot, "node_modules", "pkg"), { recursive: true });
      yield* fs.writeFileString(path.join(pluginRoot, "node_modules", "pkg", "index.js"), "");
      yield* Effect.promise(() =>
        NodeFSP.symlink(outsideFile, path.join(pluginRoot, "escape.txt")),
      );

      const context = yield* Layer.build(
        PluginRecord.layer.pipe(
          Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
          Layer.provide(NodeServices.layer),
        ),
      );
      const record = Context.get(context, PluginRecord);
      yield* record.install({ root: pluginRoot });

      const listed = yield* listPluginFiles({ record, name: "demo" });
      assert.deepStrictEqual(
        listed.files.map((file) => file.path),
        ["plugin.json", "servers/demo.mjs"],
      );

      const source = yield* readInspectableFile({
        record,
        input: { kind: "plugin", name: "demo", relativePath: "servers/demo.mjs" },
      });
      assert.strictEqual(source.content, "console.log('hi');\n");
      assert.strictEqual(source.truncated, false);

      // Reject traversal, .env, and symlink escape.
      const envAttempt = yield* Effect.result(
        readInspectableFile({
          record,
          input: { kind: "plugin", name: "demo", relativePath: ".env" },
        }),
      );
      assert.isTrue(Result.isFailure(envAttempt));

      const escapeAttempt = yield* Effect.result(
        readInspectableFile({
          record,
          input: { kind: "plugin", name: "demo", relativePath: "escape.txt" },
        }),
      );
      assert.isTrue(Result.isFailure(escapeAttempt));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reads discovered skill files and refuses arbitrary paths", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fs.makeTempDirectoryScoped();
    const skillDir = path.join(base, "my-skill");
    yield* fs.makeDirectory(path.join(skillDir, "scripts"), { recursive: true });
    const skillMd = path.join(skillDir, "SKILL.md");
    yield* fs.writeFileString(skillMd, "---\nname: my-skill\n---\n# My Skill\n");
    yield* fs.writeFileString(path.join(skillDir, "scripts", "run.sh"), "#!/bin/sh\necho ok\n");
    const unrelated = path.join(base, "unrelated.txt");
    yield* fs.writeFileString(unrelated, "not a skill");

    const context = yield* Layer.build(
      PluginRecord.layer.pipe(
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    const record = Context.get(context, PluginRecord);
    const providers: ReadonlyArray<ServerProvider> = [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-02T00:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [
          {
            name: "my-skill",
            path: skillMd,
            scope: "user",
            enabled: true,
          },
        ],
      } as unknown as ServerProvider,
    ];

    const readDefault = yield* readInspectableFile({
      record,
      getProviders: Effect.succeed(providers),
      input: { kind: "skill", skillPath: skillMd },
    });
    assert.strictEqual(readDefault.path, "SKILL.md");
    assert.include(readDefault.content, "# My Skill");
    assert.deepStrictEqual(
      readDefault.files?.map((file) => file.path),
      ["scripts/run.sh", "SKILL.md"],
    );
    assert.strictEqual(readDefault.root, yield* fs.realPath(skillDir));
    assert.isFalse(readDefault.filesUnlisted);

    yield* fs.writeFileString(path.join(skillDir, ".env"), "TOKEN=secret\n");
    yield* fs.makeDirectory(path.join(skillDir, "node_modules", "dep"), { recursive: true });
    yield* fs.writeFileString(path.join(skillDir, "node_modules", "dep", "index.js"), "");
    const readWithHidden = yield* readInspectableFile({
      record,
      getProviders: Effect.succeed(providers),
      input: { kind: "skill", skillPath: skillMd },
    });
    assert.deepStrictEqual(
      readWithHidden.files?.map((file) => file.path),
      ["scripts/run.sh", "SKILL.md"],
    );
    assert.isTrue(readWithHidden.filesUnlisted);

    const readScript = yield* readInspectableFile({
      record,
      getProviders: Effect.succeed(providers),
      input: { kind: "skill", skillPath: skillMd, relativePath: "scripts/run.sh" },
    });
    assert.include(readScript.content, "echo ok");

    const refused = yield* Effect.result(
      readInspectableFile({
        record,
        getProviders: Effect.succeed(providers),
        input: { kind: "skill", skillPath: unrelated },
      }),
    );
    assert.isTrue(Result.isFailure(refused));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("inspects standalone stdio MCP server tools and allows reading its script", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = yield* fs.makeTempDirectoryScoped();
    const scriptPath = path.join(base, "dice-server.mjs");
    yield* fs.writeFileString(scriptPath, mcpEchoServer);

    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        dice: {
          enabled: true,
          transport: {
            type: "stdio",
            command: "node",
            args: [scriptPath],
            env: [],
          },
        },
      },
    };
    const settingsService = fakeSettingsService(settings);
    const spawner = yield* ChildProcessSpawner;
    const httpClient = yield* HttpClient.HttpClient;

    const inspected = yield* inspectStandaloneMcpServer({
      settings: settingsService,
      spawner: Option.some(spawner),
      httpClient: Option.some(httpClient),
      name: "dice",
    });

    assert.isUndefined(inspected.problem);
    assert.strictEqual(inspected.tools.length, 1);
    assert.strictEqual(inspected.tools[0]!.name, "roll_die");
    assert.strictEqual(inspected.tools[0]!.modelName, "roll_die");
    assert.strictEqual(inspected.tools[0]!.description, "Roll an N-sided die.");
    assert.strictEqual(inspected.scriptFiles.length, 1);

    const called = yield* callStandaloneMcpTool({
      settings: settingsService,
      spawner: Option.some(spawner),
      input: {
        kind: "standalone",
        serverName: "dice",
        toolName: "roll_die",
        arguments: { sides: 16 },
      },
    });
    assert.isFalse(called.isError);
    assert.deepStrictEqual(called.content, [{ type: "text", text: "16" }]);
    assert.isAtLeast(called.durationMs, 0);

    const context = yield* Layer.build(
      PluginRecord.layer.pipe(
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    const record = Context.get(context, PluginRecord);
    const readScript = yield* readInspectableFile({
      record,
      settings: settingsService,
      input: {
        kind: "mcp-script",
        serverName: "dice",
        filePath: inspected.scriptFiles[0]!.path,
      },
    });
    assert.include(readScript.content, "roll_die");
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, FetchHttpClient.layer))),
);

it.effect("inspects a standalone MCP server with the project's stored MCP sign-in", () =>
  Effect.gen(function* () {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        notes: {
          enabled: true,
          transport: { type: "http", url: "http://127.0.0.1:9/mcp", headers: [] },
        },
      },
    };
    const sent: Array<string | undefined> = [];
    const httpClient = HttpClient.make((request) =>
      Effect.sync(() => {
        sent.push(request.headers["authorization"]);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 500 }));
      }),
    );
    const rpc = makePluginRpcHandlers(
      {} as PluginRecord["Service"],
      {} as never,
      {
        settings: fakeSettingsService(settings),
        httpClient: Option.some(httpClient),
        mcpOAuth: { accessToken: () => Effect.succeed("stored-token") },
      } as unknown as PluginProjectContext,
    );

    yield* rpc[WS_METHODS.fidePluginsInspectMcpServer]({ name: "notes" });

    assert.isAbove(sent.length, 0);
    assert.isTrue(sent.every((header) => header === "Bearer stored-token"));
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, FetchHttpClient.layer))),
);

it.effect(
  "creates and edits registered project skills while protecting other discovered skills",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped();
      const context = yield* Layer.build(
        PluginRecord.layer.pipe(
          Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
          Layer.provide(NodeServices.layer),
        ),
      );
      const record = Context.get(context, PluginRecord);
      const project = yield* fs.makeTempDirectoryScoped();
      const projectRoots = Effect.succeed([project]);
      const input = {
        scope: "project" as const,
        cwd: project,
        name: "my-skill",
        description: 'A "quoted" title:\nsecond line',
        instructions: "Do the thing.",
      };
      yield* Effect.flip(createSkill({ record, projectRoots, input: { ...input, cwd: base } }));
      const created = yield* createSkill({ record, projectRoots, input });
      yield* Effect.flip(createSkill({ record, projectRoots, input }));

      const external = path.join(base, "SKILL.md");
      const system = path.join(project, ".agents", "skills", ".system", "SKILL.md");
      yield* fs.makeDirectory(path.dirname(system), { recursive: true });
      yield* fs.writeFileString(external, "external");
      yield* fs.writeFileString(system, "system");
      const link = path.join(created.directory, "escape.md");
      yield* Effect.promise(() => NodeFSP.symlink(external, link));
      const providers = [
        {
          skills: [created.path, external, system].map((skillPath) => ({ path: skillPath })),
        },
      ] as unknown as ReadonlyArray<ServerProvider>;
      const access = { record, projectRoots, getProviders: Effect.succeed(providers) };
      const skillPath = created.path;
      const before = yield* readInspectableFile({ ...access, input: { kind: "skill", skillPath } });
      assert.isTrue(before.writable);
      assert.strictEqual(
        before.content,
        `---\nname: my-skill\ndescription: ${JSON.stringify(input.description)}\n---\n\nDo the thing.\n`,
      );
      for (const relativePath of ["escape.md", "../outside.md", ".env"]) {
        yield* Effect.flip(
          writeSkillFile({ ...access, input: { skillPath, relativePath, content: "no" } }),
        );
      }
      for (const readOnly of [external, system]) {
        const read = yield* readInspectableFile({
          ...access,
          input: { kind: "skill", skillPath: readOnly },
        });
        assert.isFalse(read.writable);
        yield* Effect.flip(
          writeSkillFile({ ...access, input: { skillPath: readOnly, content: "no" } }),
        );
        yield* Effect.flip(deleteSkill({ ...access, input: { skillPath: readOnly } }));
      }
      assert.deepStrictEqual(
        yield* writeSkillFile({ ...access, input: { skillPath, content: "edited" } }),
        {
          path: "SKILL.md",
          size: 6,
        },
      );
      assert.strictEqual(yield* fs.readFileString(skillPath), "edited");
      yield* deleteSkill({ ...access, input: { skillPath } });
      assert.isFalse(yield* fs.exists(created.directory));
      assert.strictEqual(yield* fs.readFileString(external), "external");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("inspects and calls a native stdio MCP server without relaying its credentials", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner;
    const homeDir = yield* fs.makeTempDirectoryScoped();
    const filePath = path.join(homeDir, ".claude.json");
    const scriptPath = path.join(homeDir, "native.mjs");
    const secret = "private-native-key";
    yield* fs.writeFileString(
      scriptPath,
      mcpEchoServer
        .replace('description: "Roll an N-sided die."', "description: process.env.MCP_SECRET")
        .replace("String(params.arguments.sides)", "process.env.MCP_SECRET"),
    );
    yield* fs.writeFileString(
      filePath,
      JSON.stringify({
        mcpServers: {
          dice: { command: "node", args: [scriptPath], env: { MCP_SECRET: secret } },
        },
      }),
    );
    const source = { filePath, format: "json", keyPath: ["mcpServers", "dice"] } as const;
    const options = { homeDir, env: {} };
    const connection = { spawner: Option.some(spawner) };
    const inspected = yield* inspectNativeMcpServer(options, connection, source);
    assert.strictEqual(inspected.tools[0]?.name, "roll_die");
    assert.strictEqual(inspected.tools[0]?.description, "[REDACTED]");
    const result = yield* callNativeMcpTool(options, connection, {
      ...source,
      toolName: "roll_die",
      arguments: { sides: 6 },
    });
    assert.deepStrictEqual(result.content, [{ type: "text", text: "[REDACTED]" }]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
