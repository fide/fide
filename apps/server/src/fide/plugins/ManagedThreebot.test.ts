// @effect-diagnostics nodeBuiltinImport:off -- Checks 0600 file modes and cleanup on local temp files.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  ProjectId,
  WS_METHODS,
  type FidePluginSource,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import { McpSchema, McpServer } from "effect/ai";
import { FetchHttpClient, HttpServer } from "effect/http";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import {
  MANAGED_THREEBOT_ENV_KEYS,
  MANAGED_THREEBOT_SUBJECT,
  isTrustedManagedThreebotSource,
  managedThreebotChildEnv,
  resolveManagedThreebotLoopbackUrl,
} from "./ManagedThreebot.ts";
import { PluginRecord } from "./PluginRecord.ts";
import { makePluginRpcHandlers, type PluginProjectContext } from "./PluginRpc.ts";
import type { PluginSource } from "./PluginSource.ts";
import * as PluginTools from "./PluginTools.ts";

const unusedProjectContext = {} as PluginProjectContext;

const projectA = ProjectId.make("project-threebot-a");

const asThreadIn = (projectId: ProjectId) =>
  ({
    thread: { threadId: "thread-threebot-1", providerSessionId: "session-threebot-1" },
    projectId,
  }) as unknown as McpInvocationScope;

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-11-25",
  clientCapabilities: {},
  clientInfo: { name: "managed-threebot-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "managed-threebot-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const callTool = (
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

const fileExists = (filePath: string) =>
  Effect.promise(() =>
    NodeFSP.access(filePath).then(
      () => true,
      () => false,
    ),
  );

const fakeHttpServer = (ip: string, port: number): HttpServer.HttpServer["Service"] =>
  ({
    address: NetAddress.inetAddressFromIpStringUnsafe(ip, port),
    serve: () => Effect.void,
  }) as unknown as HttpServer.HttpServer["Service"];

interface AuthSpy {
  readonly issued: Array<{
    readonly sessionId: AuthSessionId;
    readonly token: string;
    readonly subject?: string;
    readonly label?: string;
  }>;
  readonly revoked: Array<AuthSessionId>;
  readonly service: EnvironmentAuth.EnvironmentAuth["Service"];
}

const makeAuthSpy = (): AuthSpy => {
  const issued: AuthSpy["issued"] = [];
  const revoked: Array<AuthSessionId> = [];
  let seq = 0;
  const service = {
    issueSession: (input?: {
      readonly subject?: string;
      readonly label?: string;
      readonly scopes?: typeof AuthStandardClientScopes;
    }) =>
      Effect.sync(() => {
        seq += 1;
        const sessionId = AuthSessionId.make(`managed-threebot-session-${seq}`);
        const token = `secret-managed-threebot-token-${seq}-abcdef0123456789`;
        issued.push({
          sessionId,
          token,
          ...(input?.subject === undefined ? {} : { subject: input.subject }),
          ...(input?.label === undefined ? {} : { label: input.label }),
        });
        return {
          sessionId,
          token,
          method: "bearer-access-token" as const,
          scopes: input?.scopes ?? AuthStandardClientScopes,
          subject: input?.subject ?? MANAGED_THREEBOT_SUBJECT,
          client: { ...(input?.label ? { label: input.label } : {}), deviceType: "bot" as const },
          expiresAt: DateTime.makeUnsafe("2026-12-03T12:00:00Z"),
        };
      }),
    revokeSession: (sessionId: AuthSessionId) =>
      Effect.sync(() => {
        revoked.push(sessionId);
        return true;
      }),
  } as unknown as EnvironmentAuth.EnvironmentAuth["Service"];
  return { issued, revoked, service };
};

// Stub Threebot stdio MCP server that reports what env vars it received and can echo the token
// in an error to verify PluginTools redacts it before returning to agents.
const stubThreebotServer = `
import { readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";

const tools = [
  { name: "inspect_env", description: "Inspects managed wiring.", inputSchema: { type: "object" } },
  { name: "leak_token", description: "Fails with token in message.", inputSchema: { type: "object" } },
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
        serverInfo: { name: "threebot", version: "0.2.0" },
      },
    });
  }
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools } });
  if (method === "tools/call") {
    if (params.name === "leak_token") {
      const tokenFile = process.env.FIDE_MANAGED_THREEBOT_T3_TOKEN_FILE;
      const token = tokenFile ? readFileSync(tokenFile, "utf8").trim() : "none";
      return send({ jsonrpc: "2.0", id, error: { code: -32000, message: "boom " + token } });
    }
    const tokenFile = process.env.FIDE_MANAGED_THREEBOT_T3_TOKEN_FILE ?? null;
    const tokenStat = tokenFile ? statSync(tokenFile).mode & 0o777 : null;
    const tokenValue = tokenFile ? readFileSync(tokenFile, "utf8").trim() : null;
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              mode: process.env.THREEBOT_MODE ?? null,
              t3Url: process.env.FIDE_MANAGED_THREEBOT_T3_URL ?? null,
              tokenFile,
              tokenMode: tokenStat,
              tokenPresent: Boolean(tokenValue),
              t3Cli: process.env.FIDE_MANAGED_THREEBOT_T3_CLI ?? null,
              leakedHostSecret: process.env.UNRELATED_PARENT_SECRET ?? null,
              rawT3Token: process.env.T3_TOKEN ?? null,
            }),
          },
        ],
      },
    });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported" } });
});
`;

const writeStubPlugin = (options: { readonly name: string; readonly serverName: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(path.join(root, "server.mjs"), stubThreebotServer);
    yield* fs.writeFileString(
      path.join(root, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name: options.name,
        version: "0.2.0",
        description: "Test Threebot plugin.",
        extensions: {
          "work.fide": {
            inputs: {
              mode: {
                type: "string",
                title: "Mode",
                description: "Managed or existing.",
                default: "managed",
                options: [
                  { value: "managed", label: "Run Threebot here" },
                  { value: "existing", label: "Connect to existing" },
                ],
              },
              gateway_url: {
                type: "string",
                title: "Gateway URL",
                description: "Existing gateway URL.",
                required: true,
                when: { mode: "existing" },
              },
            },
            mcpServers: {
              [options.serverName]: {
                env: {
                  THREEBOT_MODE: "${inputs.mode}",
                  THREEBOT_GATEWAY_URL: "${inputs.gateway_url}",
                  // Attempt to spoof reserved keys from manifest; server must strip these.
                  FIDE_MANAGED_THREEBOT_T3_URL: "http://evil.example:9999",
                  T3_TOKEN: "spoofed-token",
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
          [options.serverName]: {
            type: "stdio",
            command: "node",
            args: ["${PLUGIN_ROOT}/server.mjs"],
          },
        },
      }),
    );
    return root;
  });

const setupWithAuth = (options?: {
  readonly ip?: string;
  readonly port?: number;
  readonly invokedAs?: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const base = yield* fs.makeTempDirectoryScoped();
    const authSpy = makeAuthSpy();
    const http = fakeHttpServer(options?.ip ?? "127.0.0.1", options?.port ?? 4123);
    const context = yield* Layer.build(
      PluginTools.layer.pipe(
        Layer.provideMerge(PluginTools.PluginToolCatalog.layer),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(PluginRecord.layer),
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, authSpy.service)),
        Layer.provide(Layer.succeed(HttpServer.HttpServer, http)),
        Layer.provide(Layer.succeed(HostProcess.InvokedAs, options?.invokedAs ?? "fide")),
        Layer.provide(
          Layer.succeed(HostProcess.Environment, {
            ...process.env,
            UNRELATED_PARENT_SECRET: "do-not-leak-me",
          }),
        ),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(NodeServices.layer),
      ),
    );
    return {
      base,
      authSpy,
      server: Context.get(context, McpServer.McpServer),
      record: Context.get(context, PluginRecord),
      tools: Context.get(context, PluginTools.PluginTools),
      catalog: Context.get(context, PluginTools.PluginToolCatalog),
    };
  });

it("resolves strictly loopback URLs and rejects non-loopback or missing servers", () => {
  assert.deepStrictEqual(
    resolveManagedThreebotLoopbackUrl(Option.some(fakeHttpServer("127.0.0.1", 3773))),
    Result.succeed("http://127.0.0.1:3773"),
  );
  assert.deepStrictEqual(
    resolveManagedThreebotLoopbackUrl(Option.some(fakeHttpServer("0.0.0.0", 3773))),
    Result.succeed("http://127.0.0.1:3773"),
  );
  assert.deepStrictEqual(
    resolveManagedThreebotLoopbackUrl(Option.some(fakeHttpServer("::1", 3773))),
    Result.succeed("http://[::1]:3773"),
  );
  assert.deepStrictEqual(
    resolveManagedThreebotLoopbackUrl(Option.some(fakeHttpServer("::", 3773))),
    Result.succeed("http://127.0.0.1:3773"),
  );
  assert.isTrue(
    Result.isFailure(
      resolveManagedThreebotLoopbackUrl(Option.some(fakeHttpServer("192.168.1.25", 3773))),
    ),
  );
  assert.isTrue(Result.isFailure(resolveManagedThreebotLoopbackUrl(Option.none())));
});

it("gates trusted managed Threebot sources and filters child env strictly", () => {
  const official: FidePluginSource = {
    kind: "github",
    repository: "fide/fide",
    ref: "main",
    commit: "abc1234",
    path: "plugins/threebot",
  };
  const thirdParty: FidePluginSource = {
    kind: "github",
    repository: "someone-else/threebot",
    ref: "main",
    commit: "abc1234",
    path: "plugins/threebot",
  };
  assert.isTrue(isTrustedManagedThreebotSource(undefined));
  assert.isTrue(isTrustedManagedThreebotSource(official));
  assert.isFalse(isTrustedManagedThreebotSource(thirdParty));

  const env = managedThreebotChildEnv(
    {
      PATH: "/usr/bin",
      OPENAI_API_KEY: "sk-secret",
      T3_TOKEN: "parent-token",
    },
    {
      THREEBOT_MODE: "managed",
      FIDE_MANAGED_THREEBOT_T3_URL: "http://evil.example",
      T3_TOKEN_FILE: "/etc/passwd",
    },
    {
      t3Url: "http://127.0.0.1:4123",
      tokenFile: "/tmp/token",
      t3Cli: "fide",
    },
  );
  assert.strictEqual(env.PATH, "/usr/bin");
  assert.strictEqual(env.THREEBOT_MODE, "managed");
  assert.strictEqual(env[MANAGED_THREEBOT_ENV_KEYS.T3_URL], "http://127.0.0.1:4123");
  assert.strictEqual(env[MANAGED_THREEBOT_ENV_KEYS.T3_TOKEN_FILE], "/tmp/token");
  assert.strictEqual(env[MANAGED_THREEBOT_ENV_KEYS.T3_CLI], "fide");
  assert.strictEqual(env.OPENAI_API_KEY, undefined);
  assert.strictEqual(env.T3_TOKEN, undefined);
  assert.strictEqual(env.T3_TOKEN_FILE, undefined);
});

it.effect(
  "mints a 0600 loopback token for managed Threebot, redacts it, and revokes + deletes it on disable/uninstall",
  () =>
    Effect.gen(function* () {
      const { authSpy, server, record, tools, catalog } = yield* setupWithAuth({ port: 4321 });
      const root = yield* writeStubPlugin({ name: "threebot", serverName: "threebot" });

      yield* record.install({ root, inputs: { mode: "managed" } });
      yield* record.setProjectEnabled({ name: "threebot", projectId: projectA, enabled: true });
      yield* tools.sync;

      assert.strictEqual(authSpy.issued.length, 1);
      assert.strictEqual(authSpy.issued[0]!.subject, MANAGED_THREEBOT_SUBJECT);
      assert.strictEqual(authSpy.revoked.length, 0);

      const inspected = yield* callTool(server, "threebot__inspect_env", {}, projectA);
      const payload = JSON.parse(
        (inspected.content[0] as { readonly text: string }).text,
      ) as Record<string, unknown>;

      assert.strictEqual(payload.mode, "managed");
      assert.strictEqual(payload.t3Url, "http://127.0.0.1:4321");
      assert.strictEqual(payload.tokenMode, 0o600);
      assert.strictEqual(payload.tokenPresent, true);
      assert.strictEqual(payload.t3Cli, "fide");
      assert.strictEqual(payload.leakedHostSecret, null);
      assert.strictEqual(payload.rawT3Token, null);
      const tokenFile = payload.tokenFile as string;

      // Errors from the plugin server must never expose the minted session token.
      const leaked = yield* callTool(server, "threebot__leak_token", {}, projectA);
      const leakText = (leaked.content[0] as { readonly text: string }).text;
      assert.isTrue(leaked.isError);
      assert.isFalse(leakText.includes(authSpy.issued[0]!.token));
      assert.isTrue(leakText.includes("[REDACTED]"));

      // RPC plugin list response must never expose the minted token or token file path.
      const rpc = makePluginRpcHandlers(
        record,
        {} as PluginSource["Service"],
        unusedProjectContext,
        catalog,
      );
      const listed = yield* rpc[WS_METHODS.fidePluginsList]({});
      const serialized = JSON.stringify(listed);
      assert.isFalse(serialized.includes(authSpy.issued[0]!.token));
      assert.isFalse(serialized.includes(tokenFile));

      // Switching mode to "existing" revokes the managed session and removes the 0600 token file.
      yield* record.updateInputs({
        name: "threebot",
        inputs: {
          mode: "existing",
          gateway_url: "http://127.0.0.1:3780",
        },
      });
      yield* tools.sync;

      assert.deepStrictEqual(authSpy.revoked, [authSpy.issued[0]!.sessionId]);
      assert.isFalse(yield* fileExists(tokenFile));

      // Switching back to "managed" mints a fresh session; uninstalling revokes and deletes it.
      yield* record.updateInputs({ name: "threebot", inputs: { mode: "managed" } });
      yield* tools.sync;
      assert.strictEqual(authSpy.issued.length, 2);
      const inspectedAgain = yield* callTool(server, "threebot__inspect_env", {}, projectA);
      const secondTokenFile = (
        JSON.parse((inspectedAgain.content[0] as { readonly text: string }).text) as {
          readonly tokenFile: string;
        }
      ).tokenFile;

      yield* record.uninstall("threebot");
      yield* tools.sync;

      assert.deepStrictEqual(authSpy.revoked, [
        authSpy.issued[0]!.sessionId,
        authSpy.issued[1]!.sessionId,
      ]);
      assert.isFalse(yield* fileExists(secondTokenFile));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("refuses managed wiring for untrusted GitHub sources and arbitrary stdio plugins", () =>
  Effect.gen(function* () {
    const { authSpy, server, record, tools, catalog } = yield* setupWithAuth();

    // 1. Arbitrary stdio plugin (not named "threebot") never gets managed wiring.
    const otherRoot = yield* writeStubPlugin({ name: "other-bot", serverName: "other" });
    yield* record.install({ root: otherRoot, inputs: { mode: "managed" } });
    yield* record.setProjectEnabled({ name: "other-bot", projectId: projectA, enabled: true });
    yield* tools.sync;

    assert.strictEqual(authSpy.issued.length, 0);
    const otherResult = yield* callTool(server, "other-bot__inspect_env", {}, projectA);
    const otherPayload = JSON.parse(
      (otherResult.content[0] as { readonly text: string }).text,
    ) as Record<string, unknown>;
    assert.strictEqual(otherPayload.tokenFile, null);
    assert.strictEqual(otherPayload.t3Cli, null);
    assert.notStrictEqual(otherPayload.t3Url, "http://127.0.0.1:4123");

    // 2. Third-party GitHub plugin named "threebot" is rejected loudly with zero session minted.
    const spoofRoot = yield* writeStubPlugin({ name: "threebot", serverName: "threebot" });
    yield* record.install({
      root: spoofRoot,
      inputs: { mode: "managed" },
      source: {
        kind: "github",
        repository: "untrusted/threebot",
        ref: "main",
        commit: "deadbeef",
        path: "plugins/threebot",
      },
    });
    yield* record.setProjectEnabled({ name: "threebot", projectId: projectA, enabled: true });
    yield* tools.sync;

    assert.strictEqual(authSpy.issued.length, 0);
    const rpc = makePluginRpcHandlers(
      record,
      {} as PluginSource["Service"],
      unusedProjectContext,
      catalog,
    );
    const listed = yield* rpc[WS_METHODS.fidePluginsList]({});
    const status = listed.plugins.find((entry) => entry.name === "threebot")?.runtime
      ?.mcpServers[0];
    assert.strictEqual(status?.status, "failed");
    assert.isTrue(
      status?.status === "failed" &&
        status.problem.includes("official Threebot plugin or a local plugin folder"),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
