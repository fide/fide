// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local mock OAuth + MCP HTTP server and PKCE check.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Local mock OAuth + MCP HTTP server.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId, WS_METHODS } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";
import { McpSchema, McpServer } from "effect/ai";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { PLUGIN_OAUTH_CALLBACK_PATH, PluginOAuth, parseWwwAuthenticate } from "./PluginOAuth.ts";
import { PluginRecord, pluginOAuthSecretKey } from "./PluginRecord.ts";
import { makePluginRpcHandlers, type PluginProjectContext } from "./PluginRpc.ts";
import * as PluginSkills from "./PluginSkills.ts";
import type { PluginSource } from "./PluginSource.ts";
import { PluginToolCatalog } from "./PluginToolCatalog.ts";
import * as PluginTools from "./PluginTools.ts";

const unusedProjectContext = {} as PluginProjectContext;

const projectA = ProjectId.make("project-oauth-a");
const threadA = ThreadId.make("thread-oauth-a");

const asThreadIn = (projectId: ProjectId) =>
  ({
    thread: { threadId: "thread-oauth-1", providerSessionId: "session-oauth-1" },
    projectId,
    client: { access: "full-access", clientId: "test", clientName: "test", isOrchestrator: true },
  }) as unknown as McpInvocationScope;

const readBody = (req: NodeHttp.IncomingMessage) =>
  new Promise<string>((resolve) => {
    const chunks: Array<Buffer> = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });

interface MockOAuthServerOptions {
  /** Omit RFC 9728 protected resource metadata so client must fall back to RFC 8707 MCP URL. */
  readonly omitProtectedResourceMetadata?: boolean;
  /** Append a trailing slash to metadata.issuer (JumpCloud quirk). */
  readonly trailingSlashIssuer?: boolean;
  /** Override authorization_endpoint hostname (e.g. accounts.google.com). */
  readonly authorizationEndpointOverride?: string;
  /** Disable DCR registration endpoint. */
  readonly disableDcr?: boolean;
  /** Return this error on refresh_token calls instead of issuing new tokens. */
  readonly refreshFailure?: { readonly status: number; readonly error?: string };
  /** Token lifetime in seconds returned by token endpoint. */
  readonly expiresIn?: number;
  /** Scope required on tools/call (triggers 403 insufficient_scope when missing). */
  readonly requiredToolScope?: string;
}

interface MockOAuthServerHandle {
  readonly baseUrl: string;
  readonly mcpUrl: string;
  readonly altMcpUrl: string;
  readonly metadataUrl: string;
  readonly state: {
    dcrRequests: number;
    tokenExchanges: Array<Record<string, string>>;
    refreshRequests: Array<Record<string, string>>;
    mcpAuthHeaders: Array<string | undefined>;
    activeAccessTokens: Set<string>;
    tokenScopes: Map<string, string>;
    issuerOverride: string | undefined;
    refreshFailure: { readonly status: number; readonly error?: string } | undefined;
    requiredToolScope: string | undefined;
    expiresIn: number;
  };
}

const startMockOAuthMcpServer = (options: MockOAuthServerOptions = {}) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ server: NodeHttp.Server; handle: MockOAuthServerHandle }>((resolve) => {
          const state: MockOAuthServerHandle["state"] = {
            dcrRequests: 0,
            tokenExchanges: [],
            refreshRequests: [],
            mcpAuthHeaders: [],
            activeAccessTokens: new Set<string>(),
            tokenScopes: new Map<string, string>(),
            issuerOverride: undefined,
            refreshFailure: options.refreshFailure,
            requiredToolScope: options.requiredToolScope,
            expiresIn: options.expiresIn ?? 3600,
          };
          const codes = new Map<
            string,
            { readonly codeChallenge: string; readonly scope?: string; readonly clientId: string }
          >();
          const refreshTokens = new Map<
            string,
            { readonly clientId: string; readonly scope?: string }
          >();
          let tokenCounter = 0;

          const server = NodeHttp.createServer((req, res) => {
            void (async () => {
              const address = server.address() as NodeNet.AddressInfo;
              const baseUrl = `http://127.0.0.1:${address.port}`;
              const url = new URL(req.url ?? "/", baseUrl);
              const issuer =
                state.issuerOverride ?? (options.trailingSlashIssuer ? `${baseUrl}/` : baseUrl);

              if (
                req.method === "GET" &&
                url.pathname === "/.well-known/oauth-protected-resource/mcp"
              ) {
                if (options.omitProtectedResourceMetadata) {
                  res.writeHead(404).end();
                  return;
                }
                res.writeHead(200, { "content-type": "application/json" }).end(
                  JSON.stringify({
                    resource: `${baseUrl}/mcp`,
                    authorization_servers: [baseUrl],
                    scopes_supported: ["mcp:read"],
                  }),
                );
                return;
              }
              if (
                req.method === "GET" &&
                url.pathname === "/.well-known/oauth-protected-resource"
              ) {
                if (options.omitProtectedResourceMetadata) {
                  res.writeHead(404).end();
                  return;
                }
                res.writeHead(200, { "content-type": "application/json" }).end(
                  JSON.stringify({
                    resource: `${baseUrl}/mcp`,
                    authorization_servers: [baseUrl],
                    scopes_supported: ["mcp:read"],
                  }),
                );
                return;
              }
              if (
                req.method === "GET" &&
                (url.pathname === "/.well-known/oauth-authorization-server" ||
                  url.pathname === "/custom-metadata")
              ) {
                res.writeHead(200, { "content-type": "application/json" }).end(
                  JSON.stringify({
                    issuer,
                    authorization_endpoint:
                      options.authorizationEndpointOverride ?? `${baseUrl}/oauth/authorize`,
                    token_endpoint: `${baseUrl}/oauth/token`,
                    ...(options.disableDcr
                      ? {}
                      : { registration_endpoint: `${baseUrl}/oauth/register` }),
                    code_challenge_methods_supported: ["S256"],
                  }),
                );
                return;
              }
              if (req.method === "POST" && url.pathname === "/oauth/register") {
                state.dcrRequests += 1;
                const body = JSON.parse(await readBody(req)) as { redirect_uris?: string[] };
                res.writeHead(201, { "content-type": "application/json" }).end(
                  JSON.stringify({
                    client_id: `dcr-client-${state.dcrRequests}`,
                    redirect_uris: body.redirect_uris ?? [],
                    token_endpoint_auth_method: "none",
                  }),
                );
                return;
              }
              if (req.method === "GET" && url.pathname === "/oauth/authorize") {
                const code = `code-${++tokenCounter}`;
                codes.set(code, {
                  codeChallenge: url.searchParams.get("code_challenge") ?? "",
                  ...(url.searchParams.get("scope")
                    ? { scope: url.searchParams.get("scope")! }
                    : {}),
                  clientId: url.searchParams.get("client_id") ?? "",
                });
                const redirect = new URL(url.searchParams.get("redirect_uri") ?? baseUrl);
                redirect.searchParams.set("code", code);
                redirect.searchParams.set("state", url.searchParams.get("state") ?? "");
                res.writeHead(302, { location: redirect.toString() }).end();
                return;
              }
              if (req.method === "POST" && url.pathname === "/oauth/token") {
                const params = new URLSearchParams(await readBody(req));
                const fields = Object.fromEntries(params.entries());
                const grantType = fields.grant_type;
                if (grantType === "authorization_code") {
                  state.tokenExchanges.push(fields);
                  const issued = codes.get(fields.code ?? "");
                  if (issued === undefined) {
                    res
                      .writeHead(400, { "content-type": "application/json" })
                      .end(
                        JSON.stringify({ error: "invalid_grant", error_description: "bad code" }),
                      );
                    return;
                  }
                  const expectedChallenge = NodeCrypto.createHash("sha256")
                    .update(fields.code_verifier ?? "")
                    .digest("base64url");
                  if (expectedChallenge !== issued.codeChallenge) {
                    res
                      .writeHead(400, { "content-type": "application/json" })
                      .end(
                        JSON.stringify({ error: "invalid_grant", error_description: "bad pkce" }),
                      );
                    return;
                  }
                  codes.delete(fields.code ?? "");
                  const access = `access-${++tokenCounter}`;
                  const refresh = `refresh-${tokenCounter}`;
                  state.activeAccessTokens.add(access);
                  if (issued.scope) state.tokenScopes.set(access, issued.scope);
                  refreshTokens.set(refresh, {
                    clientId: issued.clientId,
                    ...(issued.scope === undefined ? {} : { scope: issued.scope }),
                  });
                  res.writeHead(200, { "content-type": "application/json" }).end(
                    JSON.stringify({
                      access_token: access,
                      token_type: "Bearer",
                      refresh_token: refresh,
                      expires_in: state.expiresIn,
                      ...(issued.scope === undefined ? {} : { scope: issued.scope }),
                    }),
                  );
                  return;
                }
                if (grantType === "refresh_token") {
                  state.refreshRequests.push(fields);
                  if (state.refreshFailure !== undefined) {
                    res
                      .writeHead(state.refreshFailure.status, {
                        "content-type": "application/json",
                      })
                      .end(
                        JSON.stringify(
                          state.refreshFailure.error
                            ? { error: state.refreshFailure.error }
                            : { error: "server_error" },
                        ),
                      );
                    return;
                  }
                  const record = refreshTokens.get(fields.refresh_token ?? "");
                  if (record === undefined) {
                    res
                      .writeHead(400, { "content-type": "application/json" })
                      .end(JSON.stringify({ error: "invalid_grant" }));
                    return;
                  }
                  refreshTokens.delete(fields.refresh_token ?? "");
                  const access = `access-${++tokenCounter}`;
                  const refresh = `refresh-${tokenCounter}`;
                  state.activeAccessTokens.add(access);
                  if (record.scope) state.tokenScopes.set(access, record.scope);
                  refreshTokens.set(refresh, record);
                  res.writeHead(200, { "content-type": "application/json" }).end(
                    JSON.stringify({
                      access_token: access,
                      token_type: "Bearer",
                      refresh_token: refresh,
                      expires_in: state.expiresIn,
                      ...(record.scope === undefined ? {} : { scope: record.scope }),
                    }),
                  );
                  return;
                }
              }
              if (
                req.method === "POST" &&
                (url.pathname === "/mcp" || url.pathname === "/mcp-v2")
              ) {
                const auth = req.headers.authorization;
                state.mcpAuthHeaders.push(auth);
                const token = auth?.startsWith("Bearer ")
                  ? auth.slice("Bearer ".length)
                  : undefined;
                if (token === undefined || !state.activeAccessTokens.has(token)) {
                  const wwwAuth = options.omitProtectedResourceMetadata
                    ? 'Bearer error="invalid_token"'
                    : `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp", scope="mcp:read"`;
                  res.writeHead(401, { "www-authenticate": wwwAuth }).end("Unauthorized");
                  return;
                }
                const message = JSON.parse(await readBody(req)) as {
                  id?: number;
                  method: string;
                  params?: { protocolVersion?: string; name?: string };
                };
                if (message.id === undefined) {
                  res.writeHead(202).end();
                  return;
                }
                if (message.method === "tools/call" && state.requiredToolScope !== undefined) {
                  const granted = (state.tokenScopes.get(token) ?? "").split(/\s+/);
                  if (!granted.includes(state.requiredToolScope)) {
                    res
                      .writeHead(403, {
                        "www-authenticate": `Bearer error="insufficient_scope", scope="${state.requiredToolScope}"`,
                      })
                      .end("Insufficient scope");
                    return;
                  }
                }
                const result =
                  message.method === "initialize"
                    ? {
                        protocolVersion: message.params?.protocolVersion ?? "2025-11-25",
                        capabilities: { tools: {} },
                        serverInfo: { name: "mock-oauth-mcp", version: "1.0.0" },
                      }
                    : message.method === "tools/list"
                      ? {
                          tools: [
                            {
                              name: "whoami",
                              description: "Returns the authenticated principal.",
                              inputSchema: { type: "object", properties: {} },
                            },
                          ],
                        }
                      : { content: [{ type: "text", text: `ok:${url.pathname}` }] };
                res
                  .writeHead(200, { "content-type": "application/json" })
                  .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
                return;
              }
              res.writeHead(404).end();
            })();
          });

          server.listen(0, "127.0.0.1", () => {
            const address = server.address() as NodeNet.AddressInfo;
            const baseUrl = `http://127.0.0.1:${address.port}`;
            resolve({
              server,
              handle: {
                baseUrl,
                mcpUrl: `${baseUrl}/mcp`,
                altMcpUrl: `${baseUrl}/mcp-v2`,
                metadataUrl: `${baseUrl}/custom-metadata`,
                state,
              },
            });
          });
        }),
    ),
    ({ server }) => Effect.promise(() => new Promise<void>((r) => server.close(() => r()))),
  ).pipe(Effect.map(({ handle }) => handle));

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped();
  const context = yield* Layer.build(
    Layer.mergeAll(
      PluginTools.layer,
      PluginSkills.layer,
      McpHttpServer.layerToolSearch,
      PluginOAuth.layer,
    ).pipe(
      Layer.provideMerge(PluginToolCatalog.layer),
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(PluginRecord.layer),
      Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(NodeCryptoLayer.layer))),
      Layer.provide(ServerSettingsService.layerTest()),
      Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provide(NodeServices.layer),
    ),
  );
  return {
    server: Context.get(context, McpServer.McpServer),
    record: Context.get(context, PluginRecord),
    tools: Context.get(context, PluginTools.PluginTools),
    catalog: Context.get(context, PluginToolCatalog),
    skills: Context.get(context, PluginSkills.PluginSkills),
    oauth: Context.get(context, PluginOAuth),
    secrets: Context.get(context, ServerSecretStore.ServerSecretStore),
    httpClient: Context.get(context, HttpClient.HttpClient),
  };
});

const writeRemotePlugin = (
  name: string,
  url: string,
  options?: {
    readonly auth?: Record<string, unknown>;
    readonly headers?: Record<string, string>;
    readonly inputs?: Record<string, unknown>;
    readonly url?: string;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(
      path.join(root, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name,
        version: "1.0.0",
        ...(options?.auth || options?.headers || options?.inputs
          ? {
              extensions: {
                "work.fide": {
                  ...(options.inputs ? { inputs: options.inputs } : {}),
                  ...(options.auth || options.headers || options.url
                    ? {
                        mcpServers: {
                          api: {
                            ...(options.auth ? { auth: options.auth } : {}),
                            ...(options.headers ? { headers: options.headers } : {}),
                            ...(options.url ? { url: options.url } : {}),
                          },
                        },
                      }
                    : {}),
                },
              },
            }
          : {}),
      }),
    );
    yield* fs.writeFileString(
      path.join(root, "mcp.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: {
          api: { type: "streamable-http", url },
        },
      }),
    );
    return root;
  });

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-11-25",
  clientCapabilities: {},
  clientInfo: { name: "plugin-oauth-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "plugin-oauth-test", version: "1" },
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

const runScoped = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const authorizeAndGetRedirect = (authorizationUrl: string) =>
  Effect.callback<string, string>((resume) => {
    const req = NodeHttp.get(authorizationUrl, (res) => {
      res.resume();
      const location = res.headers.location;
      if (!location) {
        resume(Effect.fail(`Expected redirect from ${authorizationUrl}, got ${res.statusCode}`));
        return;
      }
      resume(Effect.succeed(location));
    });
    req.on("error", (err) => resume(Effect.fail(err.message)));
    return Effect.sync(() => {
      req.destroy();
    });
  });

it.effect("parses WWW-Authenticate Bearer parameters", () =>
  Effect.sync(() => {
    const parsed = parseWwwAuthenticate(
      'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="read write", error="insufficient_scope"',
    );
    assert.deepStrictEqual(parsed, {
      resourceMetadata: "https://mcp.example.com/.well-known/oauth-protected-resource",
      scope: "read write",
      error: "insufficient_scope",
    });
  }),
);

it.effect(
  "completes browser PKCE sign-in, connects tools, refreshes expired tokens, and signs out immediately",
  () =>
    runScoped(
      Effect.gen(function* () {
        const mock = yield* startMockOAuthMcpServer();
        const env = yield* setup;
        const root = yield* writeRemotePlugin("hosted", mock.mcpUrl);
        yield* env.record.install({ root, enabledProjectIds: [projectA] });
        yield* env.tools.sync;

        const beforeList = yield* env.record.list();
        const beforeRuntime = env.catalog.runtimeFor(beforeList[0]!);
        assert.strictEqual(beforeRuntime.mcpServers[0]?.status, "needs-auth");
        const notices = yield* env.skills.pendingNotices(threadA, projectA);
        assert.strictEqual(notices.length, 1);
        assert.include(notices[0]!.title, "needs sign-in");

        // Start browser PKCE flow and wait concurrently while callback finishes.
        const started = yield* env.oauth.startSignIn({
          plugin: "hosted",
          server: "api",
          callbackOrigin: "http://127.0.0.1:3773",
        });
        assert.strictEqual(
          started.redirectUri,
          `http://127.0.0.1:3773${PLUGIN_OAUTH_CALLBACK_PATH}`,
        );
        assert.strictEqual(mock.state.dcrRequests, 1);

        const waitFiber = yield* Effect.forkChild(env.oauth.waitForFlow(started.flowId));
        const redirectUrl = yield* authorizeAndGetRedirect(started.authorizationUrl);
        const callbackParams = new URL(redirectUrl).searchParams;
        const callbackDone = yield* env.oauth.completeFromCallback(callbackParams);
        assert.deepStrictEqual(callbackDone, { plugin: "hosted", server: "api" });
        // A duplicate browser hit (reload/prefetch) returns the same success without re-exchanging.
        const tokenExchangesBeforeReplay = mock.state.tokenExchanges.length;
        const callbackReplay = yield* env.oauth.completeFromCallback(callbackParams);
        assert.deepStrictEqual(callbackReplay, { plugin: "hosted", server: "api" });
        assert.strictEqual(mock.state.tokenExchanges.length, tokenExchangesBeforeReplay);
        assert.deepStrictEqual(yield* Fiber.join(waitFiber), { plugin: "hosted", server: "api" });

        // Runtime status transitions to connected and tools become callable without restarting.
        const afterList = yield* env.record.list();
        const afterRuntime = env.catalog.runtimeFor(afterList[0]!);
        assert.deepStrictEqual(afterRuntime.mcpServers[0], {
          name: "api",
          status: "connected",
          toolCount: 1,
          tools: [
            {
              name: "whoami",
              modelName: "hosted__whoami",
              description: "Returns the authenticated principal.",
              inputSchema: { type: "object", properties: {} },
            },
          ],
          oauth: "connected",
        });
        // Tokens are stored in ServerSecretStore and never exposed in RPC status.
        const statusResult = yield* env.oauth.statusForPlugin("hosted");
        assert.strictEqual(JSON.stringify(statusResult).includes("access-"), false);
        assert.strictEqual(JSON.stringify(statusResult).includes("refresh-"), false);

        const tool = env.server.tools.find((entry) => entry.tool.name === "hosted__whoami");
        assert.isDefined(tool);
        const call1 = yield* callTool(env.server, "hosted__whoami", {}, projectA);
        assert.notStrictEqual(call1.isError, true);
        assert.deepStrictEqual(call1.content, [{ type: "text", text: "ok:/mcp" }]);

        // Expire the access token server-side; the next tool call refreshes transparently via 401 retry.
        mock.state.activeAccessTokens.clear();
        const call2 = yield* callTool(env.server, "hosted__whoami", {}, projectA);
        assert.notStrictEqual(call2.isError, true);
        assert.strictEqual(mock.state.refreshRequests.length, 1);

        // Sign-out immediately closes the live client and removes stored tokens.
        yield* env.oauth.signOut({ plugin: "hosted", server: "api" });
        const storedAfterSignOut = yield* env.secrets.get(pluginOAuthSecretKey("hosted"));
        assert.isTrue(Option.isNone(storedAfterSignOut));
        // Signing out unbinds the tool, so the call is rejected rather than run.
        const callAfterSignOut = yield* Effect.result(
          callTool(env.server, "hosted__whoami", {}, projectA),
        );
        assert.isTrue(Result.isFailure(callAfterSignOut));
      }),
    ),
);

it.effect("supports redirect-URL paste fallback and rejects mismatched state", () =>
  runScoped(
    Effect.gen(function* () {
      const mock = yield* startMockOAuthMcpServer();
      const env = yield* setup;
      const root = yield* writeRemotePlugin("headless", mock.mcpUrl);
      yield* env.record.install({ root, enabledProjectIds: [projectA] });

      const started = yield* env.oauth.startSignIn({ plugin: "headless", server: "api" });
      assert.strictEqual(started.redirectUri, `http://127.0.0.1${PLUGIN_OAUTH_CALLBACK_PATH}`);
      const redirectUrl = yield* authorizeAndGetRedirect(started.authorizationUrl);

      const badStateUrl = new URL(redirectUrl);
      badStateUrl.searchParams.set("state", "wrong-state");
      const badResult = yield* Effect.result(
        env.oauth.completeFromRedirectUrl({
          flowId: started.flowId,
          redirectUrl: badStateUrl.toString(),
        }),
      );
      assert.isTrue(Result.isFailure(badResult));

      // Start fresh and paste the valid redirect URL.
      const started2 = yield* env.oauth.startSignIn({ plugin: "headless", server: "api" });
      const redirectUrl2 = yield* authorizeAndGetRedirect(started2.authorizationUrl);
      const done = yield* env.oauth.completeFromRedirectUrl({
        flowId: started2.flowId,
        redirectUrl: redirectUrl2,
      });
      assert.deepStrictEqual(done, { plugin: "headless", server: "api" });
      const afterList = yield* env.record.list();
      assert.strictEqual(env.catalog.runtimeFor(afterList[0]!).mcpServers[0]?.status, "connected");
    }),
  ),
);

it.effect(
  "handles Google access_type=offline, trailing-slash issuer, RFC 8707 resource fallback, and static clientSecret",
  () =>
    runScoped(
      Effect.gen(function* () {
        const googleMock = yield* startMockOAuthMcpServer({
          omitProtectedResourceMetadata: true,
          trailingSlashIssuer: true,
          disableDcr: true,
          authorizationEndpointOverride: "https://accounts.google.com/o/oauth2/v2/auth",
        });
        const env = yield* setup;
        const root = yield* writeRemotePlugin("google-ish", googleMock.mcpUrl, {
          inputs: {
            oauth_secret: {
              type: "string",
              title: "Secret",
              description: "OAuth client secret",
              sensitive: true,
            },
          },
          auth: {
            clientId: "static-client-id",
            clientSecret: "${inputs.oauth_secret}",
            scopes: ["openid", "email"],
          },
        });
        yield* env.record.install({
          root,
          inputs: { oauth_secret: "super-secret-value" },
          enabledProjectIds: [projectA],
        });

        const started = yield* env.oauth.startSignIn({ plugin: "google-ish", server: "api" });
        const authUrl = new URL(started.authorizationUrl);
        assert.strictEqual(authUrl.hostname, "accounts.google.com");
        assert.strictEqual(authUrl.searchParams.get("access_type"), "offline");
        assert.strictEqual(authUrl.searchParams.get("client_id"), "static-client-id");
        assert.strictEqual(authUrl.searchParams.get("resource"), googleMock.mcpUrl);
        assert.strictEqual(googleMock.state.dcrRequests, 0);
      }),
    ),
);

it.effect(
  "isolates IssuerChanged, revokes only on invalid_grant, isolates URL changes, and deletes tokens on uninstall",
  () =>
    runScoped(
      Effect.gen(function* () {
        const mock = yield* startMockOAuthMcpServer({ expiresIn: 10 });
        const env = yield* setup;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* writeRemotePlugin("iso", mock.mcpUrl);
        yield* env.record.install({ root, enabledProjectIds: [projectA] });

        // Sign in (expiresIn: 10s is within the 30s refresh-ahead window).
        const started = yield* env.oauth.startSignIn({ plugin: "iso", server: "api" });
        const redirectUrl = yield* authorizeAndGetRedirect(started.authorizationUrl);
        yield* env.oauth.completeFromRedirectUrl({ flowId: started.flowId, redirectUrl });

        // 1. Transient 500 during refresh keeps the stored grant intact.
        mock.state.refreshFailure = { status: 500 };
        const countBeforeTransient = mock.state.refreshRequests.length;
        yield* callTool(env.server, "iso__whoami", {}, projectA);
        assert.isAbove(mock.state.refreshRequests.length, countBeforeTransient);
        const statusAfterTransient = yield* env.oauth.statusForPlugin("iso");
        assert.strictEqual(statusAfterTransient[0]?.status, "connected");
        mock.state.refreshFailure = undefined;

        // 2. IssuerChanged isolation: discovery returns a different issuer, so refresh must NOT send the token.
        mock.state.issuerOverride = "https://evil-as.example.com";
        const refreshesBeforeIssuerChange = mock.state.refreshRequests.length;
        yield* callTool(env.server, "iso__whoami", {}, projectA);
        assert.strictEqual(mock.state.refreshRequests.length, refreshesBeforeIssuerChange);
        const statusAfterIssuerChange = yield* env.oauth.statusForPlugin("iso");
        assert.strictEqual(statusAfterIssuerChange[0]?.status, "needs-auth");

        // Re-sign in on original issuer, then verify invalid_grant revokes the stored token.
        mock.state.issuerOverride = undefined;
        const started2 = yield* env.oauth.startSignIn({ plugin: "iso", server: "api" });
        const redirectUrl2 = yield* authorizeAndGetRedirect(started2.authorizationUrl);
        yield* env.oauth.completeFromRedirectUrl({
          flowId: started2.flowId,
          redirectUrl: redirectUrl2,
        });

        mock.state.refreshFailure = { status: 400, error: "invalid_grant" };
        yield* env.tools.retry("iso");
        const statusAfterRevoke = yield* env.oauth.statusForPlugin("iso");
        assert.strictEqual(statusAfterRevoke[0]?.status, "needs-auth");
        mock.state.refreshFailure = undefined;

        // Re-sign in, then change server URL in mcp.json: old token must NOT be sent to altMcpUrl.
        const started3 = yield* env.oauth.startSignIn({ plugin: "iso", server: "api" });
        const redirectUrl3 = yield* authorizeAndGetRedirect(started3.authorizationUrl);
        yield* env.oauth.completeFromRedirectUrl({
          flowId: started3.flowId,
          redirectUrl: redirectUrl3,
        });

        yield* fs.writeFileString(
          path.join(root, "mcp.json"),
          JSON.stringify({
            $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
            mcpServers: { api: { type: "streamable-http", url: mock.altMcpUrl } },
          }),
        );
        mock.state.mcpAuthHeaders.length = 0;
        yield* env.tools.sync;
        assert.isTrue(mock.state.mcpAuthHeaders.every((header) => header === undefined));
        const listAfterUrlChange = yield* env.record.list();
        assert.strictEqual(
          env.catalog.runtimeFor(listAfterUrlChange[0]!).mcpServers[0]?.status,
          "needs-auth",
        );

        // Uninstalling the plugin removes its OAuth secrets from ServerSecretStore.
        assert.isTrue(Option.isSome(yield* env.secrets.get(pluginOAuthSecretKey("iso"))));
        yield* env.record.uninstall("iso");
        assert.isTrue(Option.isNone(yield* env.secrets.get(pluginOAuthSecretKey("iso"))));
      }),
    ),
);

it.effect(
  "keys OAuth grants by the resolved url override, so changing the input isolates tokens",
  () =>
    runScoped(
      Effect.gen(function* () {
        const mock = yield* startMockOAuthMcpServer();
        const env = yield* setup;
        const rpc = makePluginRpcHandlers(
          env.record,
          {} as PluginSource["Service"],
          unusedProjectContext,
          env.catalog,
        );
        const root = yield* writeRemotePlugin("overridden", "https://unreachable.invalid/mcp", {
          inputs: {
            endpoint: { type: "string", title: "Endpoint", description: "MCP endpoint." },
          },
          url: "${inputs.endpoint}",
        });
        yield* env.record.install({
          root,
          inputs: { endpoint: mock.mcpUrl },
          enabledProjectIds: [projectA],
        });
        yield* env.tools.sync;

        const runtime = () =>
          env.record
            .list()
            .pipe(Effect.map((list) => env.catalog.runtimeFor(list[0]!).mcpServers[0]?.status));
        // Reaching the mock means the override, not the unreachable mcp.json default, was used.
        assert.strictEqual(yield* runtime(), "needs-auth");
        assert.strictEqual((yield* env.oauth.statusForPlugin("overridden"))[0]?.url, mock.mcpUrl);

        const started = yield* env.oauth.startSignIn({ plugin: "overridden", server: "api" });
        const redirectUrl = yield* authorizeAndGetRedirect(started.authorizationUrl);
        yield* env.oauth.completeFromRedirectUrl({ flowId: started.flowId, redirectUrl });
        assert.strictEqual(yield* runtime(), "connected");

        // A different resolved URL gets no token, as if the mcp.json URL had changed.
        mock.state.mcpAuthHeaders.length = 0;
        yield* rpc[WS_METHODS.fidePluginsUpdateInputs]({
          name: "overridden",
          inputs: { endpoint: mock.altMcpUrl },
        });
        assert.isTrue(mock.state.mcpAuthHeaders.every((header) => header === undefined));
        assert.strictEqual(yield* runtime(), "needs-auth");
        assert.strictEqual(
          (yield* env.oauth.statusForPlugin("overridden"))[0]?.url,
          mock.altMcpUrl,
        );

        // The first URL's grant is still there when the input goes back.
        yield* rpc[WS_METHODS.fidePluginsUpdateInputs]({
          name: "overridden",
          inputs: { endpoint: mock.mcpUrl },
        });
        assert.strictEqual(yield* runtime(), "connected");
      }),
    ),
);

it.effect(
  "handles 403 insufficient_scope re-consent, explicit Authorization disabling OAuth, and Claude-only oauth fixtures",
  () =>
    runScoped(
      Effect.gen(function* () {
        const mock = yield* startMockOAuthMcpServer({ requiredToolScope: "mcp:write" });
        const env = yield* setup;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        // 1. 403 insufficient_scope transitions a signed-in server back to needs-auth and upgrades scope on reconnect.
        const root = yield* writeRemotePlugin("scoped", mock.mcpUrl);
        yield* env.record.install({ root, enabledProjectIds: [projectA] });
        const started = yield* env.oauth.startSignIn({ plugin: "scoped", server: "api" });
        const redirectUrl = yield* authorizeAndGetRedirect(started.authorizationUrl);
        yield* env.oauth.completeFromRedirectUrl({ flowId: started.flowId, redirectUrl });

        const denied = yield* callTool(env.server, "scoped__whoami", {}, projectA);
        assert.strictEqual(denied.isError, true);
        const after403 = yield* env.oauth.statusForPlugin("scoped");
        assert.strictEqual(after403[0]?.status, "needs-auth");
        assert.strictEqual(after403[0]?.hasGrant, true);

        const upgraded = yield* env.oauth.startSignIn({ plugin: "scoped", server: "api" });
        assert.include(
          new URL(upgraded.authorizationUrl).searchParams.get("scope") ?? "",
          "mcp:write",
        );
        const redirectUpgraded = yield* authorizeAndGetRedirect(upgraded.authorizationUrl);
        yield* env.oauth.completeFromRedirectUrl({
          flowId: upgraded.flowId,
          redirectUrl: redirectUpgraded,
        });
        const allowed = yield* callTool(env.server, "scoped__whoami", {}, projectA);
        assert.notStrictEqual(allowed.isError, true);

        // 2. Explicit Authorization header disables OAuth fallback on 401.
        const staticRoot = yield* writeRemotePlugin("static-auth", mock.mcpUrl, {
          headers: { Authorization: "Bearer static-bad-token" },
        });
        yield* env.record.install({ root: staticRoot, enabledProjectIds: [projectA] });
        yield* env.tools.sync;
        const plugins = yield* env.record.list();
        const staticEntry = plugins.find((entry) => entry.name === "static-auth")!;
        assert.strictEqual(env.catalog.runtimeFor(staticEntry).mcpServers[0]?.status, "failed");
        const startStatic = yield* Effect.result(
          env.oauth.startSignIn({ plugin: "static-auth", server: "api" }),
        );
        assert.isTrue(Result.isFailure(startStatic));

        // 3. Claude-only plugin fixture with .mcp.json oauth block maps clientId, clientSecret, scopes, authServerMetadataUrl.
        const claudeRoot = yield* fs.makeTempDirectoryScoped();
        yield* fs.makeDirectory(path.join(claudeRoot, ".claude-plugin"), { recursive: true });
        yield* fs.writeFileString(
          path.join(claudeRoot, ".claude-plugin", "plugin.json"),
          JSON.stringify({
            name: "claude-oauth",
            userConfig: {
              secret: {
                type: "string",
                title: "Client secret",
                description: "Static client secret",
                sensitive: true,
              },
            },
          }),
        );
        yield* fs.writeFileString(
          path.join(claudeRoot, ".mcp.json"),
          JSON.stringify({
            mcpServers: {
              remote: {
                type: "http",
                url: mock.mcpUrl,
                oauth: {
                  clientId: "claude-client",
                  clientSecret: "${user_config.secret}",
                  scopes: "mcp:read mcp:write",
                  authServerMetadataUrl: mock.metadataUrl,
                },
              },
            },
          }),
        );
        yield* env.record.install({
          root: claudeRoot,
          inputs: { secret: "claude-secret-val" },
          enabledProjectIds: [projectA],
        });
        const rpc = makePluginRpcHandlers(
          env.record,
          {} as PluginSource["Service"],
          unusedProjectContext,
          env.catalog,
          env.oauth,
        );
        const claudeStart = yield* rpc[WS_METHODS.fidePluginsOAuthStart]({
          name: "claude-oauth",
          server: "remote",
        });
        const claudeAuthUrl = new URL(claudeStart.authorizationUrl);
        assert.strictEqual(claudeAuthUrl.searchParams.get("client_id"), "claude-client");
        assert.strictEqual(claudeAuthUrl.searchParams.get("scope"), "mcp:read mcp:write");
        const claudeRedirect = yield* authorizeAndGetRedirect(claudeStart.authorizationUrl);
        const claudeEntry = yield* rpc[WS_METHODS.fidePluginsOAuthComplete]({
          flowId: claudeStart.flowId,
          redirectUrl: claudeRedirect,
        });
        assert.strictEqual(claudeEntry.runtime?.mcpServers[0]?.status, "connected");
        const lastExchange = mock.state.tokenExchanges.at(-1);
        assert.strictEqual(lastExchange?.client_id, "claude-client");
        assert.strictEqual(lastExchange?.client_secret, "claude-secret-val");
      }),
    ),
);
