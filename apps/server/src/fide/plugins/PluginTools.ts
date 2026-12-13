// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 fingerprint for in-memory launch comparison.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Native realpath; see `realPath`.
import * as NodeFSP from "node:fs/promises";
import {
  activeFidePluginInputs,
  pluginServerEnabled,
  type FidePluginServerSettings,
  FidePluginError,
  isFidePluginInputActive,
  type FidePluginMcpServerStatus,
  type FidePluginMcpTool,
  type FidePluginOAuthState,
  type FidePluginsCallToolResult,
  type ProjectId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Plugin tools are gated per project by EnabledWhen, which also refuses calls.
import { McpClient, McpProtocol, McpSchema, McpServer } from "effect/ai";
import { HttpClient, HttpServer } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import packageJson from "../../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import {
  acquireManagedThreebotWiring,
  cleanupStaleManagedThreebotTokens,
  isManagedThreebotRequested,
  isTrustedManagedThreebotSource,
  managedThreebotChildEnv,
} from "./ManagedThreebot.ts";
import {
  PluginOAuth,
  expandServerAuth,
  hasExplicitAuthorizationHeader,
  resolveRemoteUrl,
  type PluginOAuthNeedsAuthInfo,
  type PluginOAuthTarget,
  type ResolvedPluginServerAuth,
} from "./PluginOAuth.ts";
import type { InputValues, InstalledPlugin } from "./PluginRecord.ts";
import { PluginRecord } from "./PluginRecord.ts";
import {
  PluginToolCatalog,
  type PluginServerAuthNotice,
  type PluginServerFailure,
  type PluginToolSummary,
} from "./PluginToolCatalog.ts";
import {
  composePluginToolMiddleware,
  redactSecrets,
  redactSecretsMiddleware,
} from "./PluginToolMiddleware.ts";
import { pluginToolName } from "./pluginToolNames.ts";
import { hookToolProblems, type PluginDefinition, type PluginMcpServer } from "./PluginManifest.ts";

export {
  PluginToolCatalog,
  type PluginRuntimeSnapshot,
  type PluginServerAuthNotice,
  type PluginServerFailure,
  type PluginToolSummary,
} from "./PluginToolCatalog.ts";

const CONNECT_TIMEOUT = Duration.seconds(30);
// Every plugin server Fide tested speaks it; a newer server negotiates down to it.
const PROTOCOL = McpProtocol.v2025_11_25;

type Launch =
  | {
      readonly transport: "stdio";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string>>;
      readonly cwd: string;
      readonly managedThreebot?: true;
    }
  | {
      readonly transport: "streamable-http";
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly auth?: ResolvedPluginServerAuth;
      readonly explicitAuthHeader: boolean;
    };

const placeholder = /\$\{(PLUGIN_ROOT|PLUGIN_DATA|inputs\.([^}]+))\}/g;
const inputPlaceholder = /\$\{inputs\.([^}]+)\}/g;
const soleInputPlaceholder = /^\$\{inputs\.([^}]+)\}$/;

/**
 * Fills `${inputs.KEY}` and, for stdio fields (`expandPluginPaths: true`), `${PLUGIN_ROOT}` and
 * `${PLUGIN_DATA}`. Remote headers keep `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` literal per Agent Plugins 1.0.0 §9.2.
 */
const expand = (
  value: string,
  vars: { readonly root: string; readonly data: string; readonly inputs: InputValues },
  specs?: PluginDefinition["inputs"],
  allInputs?: InputValues,
  expandPluginPaths = true,
): Result.Result<string, string> => {
  let problem: string | undefined;
  const filled = expandPluginPaths
    ? value.replace(placeholder, (_whole, key: string, input: string | undefined) => {
        if (key === "PLUGIN_ROOT") return vars.root;
        if (key === "PLUGIN_DATA") return vars.data;
        const given = input === undefined ? undefined : vars.inputs[input];
        if (given === undefined) {
          if (problem === undefined) {
            const inactive =
              input !== undefined &&
              specs !== undefined &&
              allInputs !== undefined &&
              Object.hasOwn(specs, input) &&
              !isFidePluginInputActive(specs, allInputs, input);
            problem = inactive
              ? `input "${input}" is inactive under the current settings`
              : `input "${input}" has no value; set it in Settings → Plugins`;
          }
          return "";
        }
        return String(given);
      })
    : value.replace(inputPlaceholder, (_whole, input: string) => {
        const given = vars.inputs[input];
        if (given === undefined) {
          if (problem === undefined) {
            const inactive =
              specs !== undefined &&
              allInputs !== undefined &&
              Object.hasOwn(specs, input) &&
              !isFidePluginInputActive(specs, allInputs, input);
            problem = inactive
              ? `input "${input}" is inactive under the current settings`
              : `input "${input}" has no value; set it in Settings → Plugins`;
          }
          return "";
        }
        return String(given);
      });
  return problem === undefined ? Result.succeed(filled) : Result.fail(problem);
};

const callPluginTool = (
  binding: Binding,
  modelName: string,
  args: unknown,
  secrets: readonly string[],
) =>
  composePluginToolMiddleware([redactSecretsMiddleware], (ctx) =>
    binding.client.callTool({
      tool: binding.tool,
      arguments: ctx.arguments as (typeof McpSchema.CallTool.payloadSchema.Type)["arguments"],
    }),
  )({ plugin: binding.plugin, toolName: binding.tool.name, modelName, arguments: args, secrets });

export const toInteractiveToolResult = (
  result: McpSchema.CallToolResult,
  started: number,
  secrets: ReadonlyArray<string> = [],
): FidePluginsCallToolResult => ({
  isError: result.isError === true,
  content:
    result.isError && secrets.length > 0
      ? result.content.map((item) =>
          item.type === "text" ? { ...item, text: redactSecrets(item.text, secrets) } : item,
        )
      : result.content,
  ...(result.structuredContent === undefined
    ? {}
    : { structuredContent: result.structuredContent }),
  durationMs: performance.now() - started,
});

const expandAll = (
  values: Readonly<Record<string, string>>,
  vars: Parameters<typeof expand>[1],
  specs?: PluginDefinition["inputs"],
  allInputs?: InputValues,
  expandPluginPaths = true,
): Result.Result<Record<string, string>, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    const filled = expand(value, vars, specs, allInputs, expandPluginPaths);
    if (Result.isFailure(filled)) return Result.fail(filled.failure);
    out[key] = filled.success;
  }
  return Result.succeed(out);
};

const launchFor = (
  server: PluginMcpServer,
  definition: PluginDefinition,
  vars: Parameters<typeof expand>[1],
  path: Path.Path,
): Result.Result<Launch, string> => {
  const activeVars = {
    root: vars.root,
    data: vars.data,
    inputs: activeFidePluginInputs(definition.inputs, vars.inputs),
  };
  if (server.transport !== "stdio") {
    if (server.transport === "sse") {
      return Result.fail(
        "uses the SSE transport, which Fide doesn't connect to; use streamable-http",
      );
    }
    const url = resolveRemoteUrl(server, definition, activeVars);
    if (Result.isFailure(url)) return Result.fail(url.failure);
    const headers = expandAll(
      { ...server.headers, ...definition.serverHeaders[server.name] },
      activeVars,
      definition.inputs,
      vars.inputs,
      false,
    );
    if (Result.isFailure(headers)) return Result.fail(headers.failure);
    const auth = expandServerAuth(definition.serverAuth[server.name], activeVars);
    if (Result.isFailure(auth)) return Result.fail(auth.failure);
    return Result.succeed({
      transport: "streamable-http",
      url: url.success,
      headers: headers.success,
      ...(auth.success === undefined ? {} : { auth: auth.success }),
      explicitAuthHeader: hasExplicitAuthorizationHeader(headers.success),
    });
  }
  const args: Array<string> = [];
  for (const arg of server.args) {
    const filled = expand(arg, activeVars, definition.inputs, vars.inputs);
    if (Result.isFailure(filled)) return Result.fail(filled.failure);
    args.push(filled.success);
  }
  const env: Record<string, string> = {};
  for (const [envKey, template] of Object.entries({
    ...server.env,
    ...definition.serverEnv[server.name],
  })) {
    const soleInput = soleInputPlaceholder.exec(template)?.[1];
    if (
      soleInput !== undefined &&
      Object.hasOwn(definition.inputs, soleInput) &&
      !isFidePluginInputActive(definition.inputs, vars.inputs, soleInput)
    ) {
      continue;
    }
    const filled = expand(template, activeVars, definition.inputs, vars.inputs);
    if (Result.isFailure(filled)) return Result.fail(filled.failure);
    env[envKey] = filled.success;
  }
  const cwd =
    server.cwd === undefined
      ? Result.succeed(activeVars.root)
      : expand(server.cwd, activeVars, definition.inputs, vars.inputs);
  if (Result.isFailure(cwd)) return Result.fail(cwd.failure);
  return Result.succeed({
    transport: "stdio",
    // The manifest reader allows only a bare executable or a ./-relative path.
    command: server.command.startsWith("./")
      ? path.resolve(activeVars.root, server.command)
      : server.command,
    args,
    env,
    cwd: path.resolve(activeVars.root, cwd.success),
  });
};

// What a stdio plugin server inherits from Fide's own environment: enough for npx, uvx, locales,
// temp files, and proxies, and nothing else, so provider keys and tokens in Fide's environment stay
// out of plugins. Based on the MCP SDK's default inherited list.
const inheritedEnvKeys = [
  "HOME",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "USER",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TMP",
  "TEMP",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "USERNAME",
  "USERPROFILE",
] as const;

export const inheritedEnv = (host: NodeJS.ProcessEnv): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const key of inheritedEnvKeys) {
    const value = host[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
};

// Native realpath, as in `PluginSource`: Effect's `FileSystem.realPath` folds `..` in link text
// lexically and can disagree with where the kernel resolves a link.
const realPath = (file: string) =>
  Effect.tryPromise({
    try: () => NodeFSP.realpath(file),
    catch: (cause) => (cause as NodeJS.ErrnoException).code ?? "an unknown error",
  });

// A changed launch (folder, inputs, URL) needs a new connection; hashed so Connection keeps no
// second copy of secret inputs beyond what the open transport needs.
const fingerprintOf = (launch: Launch): string =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(launch)).digest("hex");

interface Connection {
  readonly fingerprint: string;
  readonly scope: Scope.Closeable;
  readonly client: McpClient.McpClient;
  readonly tools: ReadonlyArray<McpSchema.Tool>;
  readonly resources: ReadonlyArray<McpSchema.Resource>;
  readonly extraSecrets?: ReadonlyArray<string>;
}

interface Binding {
  readonly server: string;
  readonly plugin: string;
  readonly client: McpClient.McpClient;
  readonly tool: McpSchema.Tool;
  readonly effectiveDescription: string | undefined;
}

interface ResourceBinding {
  readonly server: string;
  readonly plugin: string;
  readonly client: McpClient.McpClient;
}

const viewUri = (tool: McpSchema.Tool): string | undefined => {
  const meta = tool._meta as
    | { readonly ui?: { readonly resourceUri?: unknown }; readonly "ui/resourceUri"?: unknown }
    | undefined;
  const uri = meta?.ui?.resourceUri ?? meta?.["ui/resourceUri"];
  return typeof uri === "string" ? uri : undefined;
};

// MCP Apps: a tool only the app's view calls. A plugin's view needs these even when unpicked.
export const isAppOnlyTool = (tool: McpSchema.Tool) => {
  const visibility = (tool._meta as { readonly ui?: { readonly visibility?: unknown } } | undefined)
    ?.ui?.visibility;
  return Array.isArray(visibility) && visibility.length > 0 && !visibility.includes("model");
};

export const callerProject = (): ProjectId | undefined => {
  const fiber = Fiber.getCurrent();
  return fiber && Context.getOrUndefined(fiber.context, McpInvocationContext)?.projectId;
};

const failedCall = (text: string) =>
  new McpSchema.CallToolResult({ content: [{ type: "text", text }], isError: true });

export class PluginTools extends Context.Service<
  PluginTools,
  {
    /** Brings served tools in line with the plugin record; runs after each record change. */
    readonly sync: Effect.Effect<void>;
    /** Reconnects a plugin's MCP servers (or retries failed servers when omitted) and syncs. */
    readonly retry: (pluginName?: string) => Effect.Effect<void>;
  }
>()("t3/fide/plugins/PluginTools") {}

/**
 * Serves each enabled plugin's picked MCP tools, and the views they open, through Fide's
 * MCP server. A plugin's tools are listed and callable only from threads in a project it is on for.
 */
export const layer = Layer.effect(
  PluginTools,
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const record = yield* PluginRecord;
    const catalog = yield* PluginToolCatalog;
    const oauth = yield* PluginOAuth;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseHttpClient = yield* HttpClient.HttpClient;
    const environmentAuth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
    const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
    const invokedAs = yield* HostProcess.InvokedAs;
    const services = yield* Effect.context<ChildProcessSpawner | HttpClient.HttpClient>();
    const lock = yield* Semaphore.make(1);
    yield* cleanupStaleManagedThreebotTokens(config.stateDir);

    const connections = new Map<string, Connection>();
    const serverStatuses = new Map<string, FidePluginMcpServerStatus>();
    const bindings = new Map<string, Binding>();
    const resourceBindings = new Map<string, ResourceBinding>();
    // `plugin/server/tool` for every tool an enabled plugin's hook names on a connected server,
    // whether or not the server's `tools` pick serves it to agents.
    const hookBindings = new Map<string, Binding>();
    // Secret input values per plugin, for redacting plugin server errors before agents see them.
    let secretsByPlugin: ReadonlyMap<string, ReadonlyArray<string>> = new Map();
    let disabledToolsByPlugin = new Map<string, ReadonlySet<string>>();
    let enabledProjects = new Map<string, ReadonlySet<ProjectId>>();

    let serverSettings = new Map<string, typeof FidePluginServerSettings.Type | undefined>();
    const isOnHere = (plugin: string | undefined, server?: string) => {
      if (plugin === undefined) return false;
      const enabled = enabledProjects.get(plugin);
      if (enabled === undefined) return false;
      const includes = (id: ProjectId) =>
        enabled.has(id) &&
        (server === undefined || pluginServerEnabled(serverSettings.get(plugin), server, id));
      const projectId = callerProject();
      if (projectId !== undefined) return includes(projectId);
      const fiber = Fiber.getCurrent();
      const invocation = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
      const projectScope = invocation?.projectScope;
      if (projectScope === undefined || projectScope.size === 0) return false;
      // Require the plugin to be enabled on every project in the grant so a multi-project grant
      // cannot invoke a plugin that one of its projects disabled.
      for (const id of projectScope) {
        if (!includes(id)) return false;
      }
      return true;
    };

    const isReadOnlyDenied = (binding: Binding | undefined): boolean => {
      const fiber = Fiber.getCurrent();
      const invocation = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
      if (invocation?.thread !== undefined) return false;
      if (invocation?.client?.access !== "read-only") return false;
      return binding?.tool.annotations?.readOnlyHint !== true;
    };

    const isToolEnabled = (binding: Binding | undefined) =>
      binding !== undefined &&
      isOnHere(binding.plugin, binding.server) &&
      !disabledToolsByPlugin.get(binding.plugin)?.has(binding.tool.name);

    const oauthTargetFor = (
      plugin: string,
      serverName: string,
      launch: Extract<Launch, { readonly transport: "streamable-http" }>,
    ): PluginOAuthTarget => {
      const parsed = new URL(launch.url);
      parsed.hash = "";
      return {
        plugin,
        server: serverName,
        url: parsed.toString(),
        ...(launch.auth === undefined ? {} : { auth: launch.auth }),
      };
    };

    type ConnectOutcome =
      | {
          readonly kind: "connected";
          readonly scope: Scope.Closeable;
          readonly client: McpClient.McpClient;
          readonly tools: ReadonlyArray<McpSchema.Tool>;
          readonly resources: ReadonlyArray<McpSchema.Resource>;
          readonly extraSecrets?: ReadonlyArray<string>;
        }
      | { readonly kind: "needs-auth"; readonly info: PluginOAuthNeedsAuthInfo }
      | { readonly kind: "failed"; readonly problem: string };

    const disconnectServer = (pluginName: string, serverName: string) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const key = `${pluginName}/${serverName}`;
          const connection = connections.get(key);
          if (connection === undefined) return;
          connections.delete(key);
          serverStatuses.delete(key);
          for (const [toolName, binding] of bindings) {
            if (binding.client === connection.client) bindings.delete(toolName);
          }
          for (const [uri, binding] of resourceBindings) {
            if (binding.client === connection.client) resourceBindings.delete(uri);
          }
          yield* Scope.close(connection.scope, Exit.void);
        }),
      );

    let triggerSync: () => Effect.Effect<void> = () => Effect.void;

    const connect = Effect.fn("PluginTools.connect")(function* (
      plugin: string,
      serverName: string,
      launch: Launch,
    ): Effect.fn.Return<ConnectOutcome> {
      const hostEnv = yield* HostProcess.Environment;
      const scope = yield* Scope.make();
      let connectNeedsAuth: PluginOAuthNeedsAuthInfo | undefined;
      let connectExtraSecrets: ReadonlyArray<string> = [];
      let isConnected = false;
      const httpClientForLaunch =
        launch.transport === "streamable-http" && !launch.explicitAuthHeader
          ? oauth.httpClientFor(oauthTargetFor(plugin, serverName, launch), baseHttpClient, {
              onNeedsAuth: (info) =>
                Effect.suspend(() => {
                  if (!isConnected) {
                    connectNeedsAuth = info;
                    return Effect.void;
                  }
                  // Live connection lost auth (e.g. revoked token or 403 insufficient_scope): drop
                  // the dead client and refresh runtime state so Settings and threads see needs-auth.
                  return Effect.forkDetach(
                    disconnectServer(plugin, serverName).pipe(
                      Effect.andThen(triggerSync()),
                      Effect.ignore,
                    ),
                  ).pipe(Effect.asVoid);
                }),
            })
          : baseHttpClient;
      const launchServices = Context.add(services, HttpClient.HttpClient, httpClientForLaunch);
      const opened = Effect.gen(function* () {
        let stdioEnv: Record<string, string> | undefined;
        if (launch.transport === "stdio") {
          if (launch.managedThreebot === true) {
            const wiring = yield* acquireManagedThreebotWiring({
              stateDir: config.stateDir,
              environmentAuth,
              httpServer,
              invokedAs,
            });
            connectExtraSecrets = [wiring.token];
            stdioEnv = managedThreebotChildEnv(hostEnv, launch.env, wiring);
          } else {
            stdioEnv = { ...inheritedEnv(hostEnv), ...launch.env };
          }
        }
        const transport =
          launch.transport === "stdio"
            ? yield* McpClient.stdio({
                protocol: PROTOCOL,
                command: ChildProcess.make(launch.command, [...launch.args], {
                  cwd: launch.cwd,
                  env: stdioEnv ?? {},
                  extendEnv: false,
                }),
              })
            : yield* McpClient.http({
                protocol: PROTOCOL,
                url: launch.url,
                headers: launch.headers,
              });
        const client = yield* McpClient.make({
          name: "Fide",
          version: packageJson.version,
        }).pipe(Effect.provideService(McpClient.Transport, transport));
        const tools = yield* client.listTools();
        const resources =
          client.capabilities.resources !== undefined && tools.some((tool) => viewUri(tool))
            ? yield* client.listResources()
            : [];
        isConnected = true;
        return {
          scope,
          client,
          tools,
          resources,
          ...(connectExtraSecrets.length > 0 ? { extraSecrets: connectExtraSecrets } : {}),
        };
      }).pipe(
        Scope.provide(scope),
        Effect.provide(launchServices),
        Effect.timeoutOrElse({
          duration: CONNECT_TIMEOUT,
          orElse: () =>
            Effect.fail(`did not answer within ${Duration.toSeconds(CONNECT_TIMEOUT)} seconds`),
        }),
      );
      return yield* opened.pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            Scope.close(scope, Exit.void).pipe(
              Effect.as<ConnectOutcome>(
                connectNeedsAuth !== undefined
                  ? { kind: "needs-auth", info: connectNeedsAuth }
                  : {
                      kind: "failed",
                      problem: redactSecrets(
                        typeof error === "string" ? error : error.message,
                        connectExtraSecrets,
                      ),
                    },
              ),
            ),
          onSuccess: (value) => Effect.succeed<ConnectOutcome>({ kind: "connected", ...value }),
        }),
      );
    });

    const within = (base: string, target: string) =>
      target === base || target.startsWith(`${base}${path.sep}`);

    // The manifest reader rejects `..` escapes; this catches symlinks and inputs that lead out.
    // A path that doesn't resolve is left for the spawn to report.
    const stdioEscape = Effect.fn("PluginTools.stdioEscape")(function* (
      launch: Extract<Launch, { readonly transport: "stdio" }>,
      root: string,
      data: string,
    ) {
      const resolved = (file: string) => realPath(file).pipe(Effect.option);
      const rootReal = yield* resolved(root);
      const dataReal = yield* resolved(data);
      if (rootReal._tag === "None") return `has a plugin folder that can't be resolved: ${root}`;
      if (path.isAbsolute(launch.command)) {
        const command = yield* resolved(launch.command);
        if (command._tag === "Some" && !within(rootReal.value, command.value)) {
          return `command leads outside the plugin folder (to ${command.value})`;
        }
      }
      const cwd = yield* resolved(launch.cwd);
      if (
        cwd._tag === "Some" &&
        !within(rootReal.value, cwd.value) &&
        !(dataReal._tag === "Some" && within(dataReal.value, cwd.value))
      ) {
        return `cwd leads outside the plugin folder and its data folder (to ${cwd.value})`;
      }
      return undefined;
    });

    const syncUnlocked = Effect.gen(function* () {
      const problems: Array<{ readonly plugin: string; readonly problem: string }> = [];
      const pluginProblems = new Map<string, Array<string>>();
      const addPluginProblem = (plugin: string, problem: string) => {
        const list = pluginProblems.get(plugin) ?? [];
        list.push(problem);
        pluginProblems.set(plugin, list);
      };
      const plugins: ReadonlyArray<InstalledPlugin> = yield* record.list().pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logError("Fide plugin record unreadable; serving no plugin tools", {
              problem: error.message,
            }),
            [],
          ),
        ),
      );

      const overridesByPlugin = new Map(
        plugins.map((plugin) => [plugin.name, plugin.toolOverrides]),
      );
      const nextDisabledTools = new Map(
        plugins.map((plugin) => [plugin.name, new Set(plugin.disabledTools)]),
      );
      const wanted = new Map<
        string,
        { readonly plugin: string; readonly server: string; readonly launch: Launch }
      >();
      const launchFailures = new Map<
        string,
        { readonly plugin: string; readonly server: string; readonly problem: string }
      >();
      const definitions = new Map<string, PluginDefinition>();
      const pluginSecrets = new Map<string, ReadonlyArray<string>>();
      const oauthByServer = new Map<string, FidePluginOAuthState>();
      for (const plugin of plugins) {
        if (Result.isFailure(plugin.definition)) {
          if (plugin.enabledProjectIds.length > 0) {
            problems.push({ plugin: plugin.name, problem: plugin.definition.failure.message });
          }
          continue;
        }
        const definition = plugin.definition.success;
        if (plugin.enabledProjectIds.length === 0) {
          if (definition.mcpServers.some((entry) => entry.transport === "streamable-http")) {
            const resolvedOff = yield* Effect.result(record.resolveInputs(plugin.name));
            if (Result.isSuccess(resolvedOff)) {
              const data = path.join(config.stateDir, "fide", "plugin-data", plugin.name);
              for (const mcpServer of definition.mcpServers) {
                if (mcpServer.transport !== "streamable-http") continue;
                const launch = launchFor(
                  mcpServer,
                  definition,
                  { root: definition.root, data, inputs: resolvedOff.success },
                  path,
                );
                if (
                  Result.isSuccess(launch) &&
                  launch.success.transport === "streamable-http" &&
                  !launch.success.explicitAuthHeader
                ) {
                  const info = yield* oauth.oauthStateForServer(
                    oauthTargetFor(plugin.name, mcpServer.name, launch.success),
                  );
                  if (info.state !== undefined) {
                    oauthByServer.set(`${plugin.name}/${mcpServer.name}`, info.state);
                  }
                }
              }
            }
          }
          continue;
        }
        definitions.set(plugin.name, definition);
        if (definition.mcpServers.length === 0) continue;
        const resolved = yield* Effect.result(record.resolveInputs(plugin.name));
        if (Result.isFailure(resolved)) {
          const problem = resolved.failure.message;
          problems.push({ plugin: plugin.name, problem });
          for (const mcpServer of definition.mcpServers) {
            launchFailures.set(`${plugin.name}/${mcpServer.name}`, {
              plugin: plugin.name,
              server: mcpServer.name,
              problem,
            });
          }
          continue;
        }
        const inputs = resolved.success;
        const secretValues = Object.entries(definition.inputs).flatMap(([key, spec]) => {
          const value = inputs[key];
          return spec.sensitive === true && typeof value === "string" ? [value] : [];
        });
        if (secretValues.length > 0) pluginSecrets.set(plugin.name, secretValues);
        const data = path.join(config.stateDir, "fide", "plugin-data", plugin.name);
        for (const mcpServer of definition.mcpServers) {
          const key = `${plugin.name}/${mcpServer.name}`;
          const launch = launchFor(
            mcpServer,
            definition,
            { root: definition.root, data, inputs },
            path,
          );
          if (Result.isFailure(launch)) {
            const safeProblem = redactSecrets(launch.failure, secretValues);
            problems.push({
              plugin: plugin.name,
              problem: `MCP server "${mcpServer.name}" ${safeProblem}`,
            });
            launchFailures.set(key, {
              plugin: plugin.name,
              server: mcpServer.name,
              problem: safeProblem,
            });
            continue;
          }
          if (
            launch.success.transport === "streamable-http" &&
            !launch.success.explicitAuthHeader
          ) {
            const clientSecret = launch.success.auth?.clientSecret;
            if (clientSecret !== undefined) {
              pluginSecrets.set(plugin.name, [
                ...(pluginSecrets.get(plugin.name) ?? []),
                clientSecret,
              ]);
            }
            const info = yield* oauth.oauthStateForServer(
              oauthTargetFor(plugin.name, mcpServer.name, launch.success),
            );
            if (info.state !== undefined) {
              oauthByServer.set(key, info.state);
            }
          }
          let effectiveLaunch = launch.success;
          if (launch.success.transport === "stdio") {
            yield* fs.makeDirectory(data, { recursive: true }).pipe(Effect.ignore);
            const escape = yield* stdioEscape(launch.success, definition.root, data);
            if (escape !== undefined) {
              problems.push({
                plugin: plugin.name,
                problem: `MCP server "${mcpServer.name}" ${escape}`,
              });
              launchFailures.set(key, {
                plugin: plugin.name,
                server: mcpServer.name,
                problem: escape,
              });
              continue;
            }
            if (isManagedThreebotRequested(plugin.name, mcpServer.name, definition, inputs)) {
              if (!isTrustedManagedThreebotSource(plugin.source)) {
                const problem =
                  "managed Threebot mode is only available for Fide's official Threebot plugin or a local plugin folder; switch mode to \"existing\" or install Fide's Threebot plugin";
                problems.push({
                  plugin: plugin.name,
                  problem: `MCP server "${mcpServer.name}" ${problem}`,
                });
                launchFailures.set(key, {
                  plugin: plugin.name,
                  server: mcpServer.name,
                  problem,
                });
                continue;
              }
              effectiveLaunch = { ...launch.success, managedThreebot: true };
            }
          }
          wanted.set(key, {
            plugin: plugin.name,
            server: mcpServer.name,
            launch: effectiveLaunch,
          });
        }
      }

      for (const [key, connection] of connections) {
        const next = wanted.get(key);
        if (next === undefined || fingerprintOf(next.launch) !== connection.fingerprint) {
          connections.delete(key);
          serverStatuses.delete(key);
          yield* Scope.close(connection.scope, Exit.void);
        }
      }

      const pending = [...wanted].filter(([key]) => !connections.has(key));
      if (pending.length > 0) {
        const interim = new Map<string, FidePluginMcpServerStatus>();
        for (const [key, { server: name, problem }] of launchFailures) {
          interim.set(key, { name, status: "failed", problem });
        }
        for (const [key, { server: name }] of wanted) {
          const existing = serverStatuses.get(key);
          interim.set(
            key,
            connections.has(key) && existing !== undefined
              ? existing
              : { name, status: "connecting" },
          );
        }
        catalog.updateRuntime({
          servers: interim,
          oauthByServer: new Map(oauthByServer),
          problems: new Map(),
          failuresByProject: new Map(),
          authNoticesByProject: new Map(),
        });
      }

      const connectFailures = new Map<string, string>();
      const connectNeedsAuth = new Map<string, PluginOAuthNeedsAuthInfo>();
      yield* Effect.forEach(
        pending,
        ([key, { plugin, server: name, launch }]) =>
          connect(plugin, name, launch).pipe(
            Effect.tap((outcome) =>
              Effect.sync(() => {
                if (outcome.kind === "connected") {
                  connections.set(key, {
                    scope: outcome.scope,
                    client: outcome.client,
                    tools: outcome.tools,
                    resources: outcome.resources,
                    fingerprint: fingerprintOf(launch),
                    ...(outcome.extraSecrets === undefined
                      ? {}
                      : { extraSecrets: outcome.extraSecrets }),
                  });
                } else if (outcome.kind === "needs-auth") {
                  connectNeedsAuth.set(key, outcome.info);
                  oauthByServer.set(key, "needs-auth");
                } else {
                  const safeProblem = redactSecrets(
                    outcome.problem,
                    pluginSecrets.get(plugin) ?? [],
                  );
                  connectFailures.set(key, safeProblem);
                  problems.push({ plugin, problem: `MCP server "${name}" ${safeProblem}` });
                }
              }),
            ),
          ),
        { concurrency: "unbounded", discard: true },
      );

      const nextBindings = new Map<string, Binding>();
      const nextHookBindings = new Map<string, Binding>();
      const nextResources = new Map<string, ResourceBinding & { resource: McpSchema.Resource }>();
      const serverToolCounts = new Map<string, number>();
      const serverTools = new Map<string, ReadonlyArray<FidePluginMcpTool>>();
      for (const [key, { plugin, server: name }] of wanted) {
        const connection = connections.get(key);
        const definition = definitions.get(plugin);
        if (connection === undefined || definition === undefined) continue;
        const picks = definition.toolPicks[name];
        const offered = new Set(connection.tools.map((tool) => tool.name));
        for (const pick of picks ?? []) {
          if (!offered.has(pick)) {
            const problem = `MCP server "${name}" has no tool "${pick}" to pick; it offers ${[...offered].join(", ")}`;
            problems.push({ plugin, problem });
            addPluginProblem(plugin, problem);
          }
        }
        const serverHooks = definition.hooks.filter((hook) => hook.server === name);
        for (const problem of hookToolProblems(serverHooks, new Map([[name, offered]]))) {
          problems.push({ plugin, problem });
          addPluginProblem(plugin, problem);
        }
        for (const hook of serverHooks) {
          const tool = connection.tools.find((candidate) => candidate.name === hook.tool);
          if (tool !== undefined) {
            nextHookBindings.set(`${plugin}/${name}/${hook.tool}`, {
              server: name,
              plugin,
              client: connection.client,
              tool,
              effectiveDescription: undefined,
            });
          }
        }
        const picked = connection.tools.filter(
          (tool) => picks === undefined || picks.includes(tool.name),
        );
        const views = new Set(picked.map(viewUri).filter((uri) => uri !== undefined));
        const served =
          views.size === 0
            ? picked
            : [
                ...picked,
                ...connection.tools.filter((tool) => isAppOnlyTool(tool) && !picked.includes(tool)),
              ];
        const visibleTools: Array<FidePluginMcpTool> = [];
        for (const tool of served) {
          const toolName = pluginToolName(plugin, tool.name);
          if (nextBindings.has(toolName)) {
            const problem = `two of its MCP servers offer "${tool.name}"; pick it from one server only`;
            problems.push({ plugin, problem });
            addPluginProblem(plugin, problem);
            continue;
          }
          const overrides = overridesByPlugin.get(plugin);
          const override =
            overrides !== undefined && Object.hasOwn(overrides, tool.name)
              ? overrides[tool.name]?.description
              : undefined;
          const effectiveDescription = override ?? tool.description;
          nextBindings.set(toolName, {
            server: name,
            plugin,
            client: connection.client,
            tool,
            effectiveDescription,
          });
          if (!isAppOnlyTool(tool)) {
            visibleTools.push({
              name: tool.name,
              modelName: toolName,
              ...(effectiveDescription === undefined ? {} : { description: effectiveDescription }),
              ...(override === undefined ? {} : { originalDescription: tool.description ?? "" }),
              ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
            });
          }
        }
        visibleTools.sort((left, right) => left.name.localeCompare(right.name));
        serverToolCounts.set(
          key,
          visibleTools.filter((tool) => !nextDisabledTools.get(plugin)?.has(tool.name)).length,
        );
        serverTools.set(key, visibleTools);
        for (const uri of views) {
          const owner = nextResources.get(uri);
          if (owner !== undefined && owner.plugin !== plugin) {
            const problem = `its view ${uri} is already served for plugin "${owner.plugin}"; turn one of them off`;
            problems.push({ plugin, problem });
            addPluginProblem(plugin, problem);
            continue;
          }
          const resource =
            connection.resources.find((entry) => entry.uri === uri) ??
            new McpSchema.Resource({ uri, name: uri });
          nextResources.set(uri, { plugin, server: name, client: connection.client, resource });
        }
      }

      serverStatuses.clear();
      for (const [key, { server: name, problem }] of launchFailures) {
        serverStatuses.set(key, { name, status: "failed", problem });
      }
      for (const [key, { server: name }] of wanted) {
        const oauthState = oauthByServer.get(key);
        const needsAuth = connectNeedsAuth.get(key);
        const problem = connectFailures.get(key);
        if (needsAuth !== undefined) {
          serverStatuses.set(key, {
            name,
            status: "needs-auth",
            problem: needsAuth.problem,
            hasGrant: needsAuth.hasGrant,
            oauth: "needs-auth",
          });
        } else if (problem !== undefined) {
          serverStatuses.set(key, {
            name,
            status: "failed",
            problem,
            ...(oauthState === undefined ? {} : { oauth: oauthState }),
          });
        } else if (connections.has(key)) {
          serverStatuses.set(key, {
            name,
            status: "connected",
            toolCount: serverToolCounts.get(key) ?? 0,
            tools: serverTools.get(key) ?? [],
            ...(oauthState === undefined ? {} : { oauth: oauthState }),
          });
        }
      }

      const failuresByProject = new Map<ProjectId, Array<PluginServerFailure>>();
      const authNoticesByProject = new Map<ProjectId, Array<PluginServerAuthNotice>>();
      for (const plugin of plugins) {
        if (plugin.enabledProjectIds.length === 0 || Result.isFailure(plugin.definition)) continue;
        for (const mcpServer of plugin.definition.success.mcpServers) {
          const status = serverStatuses.get(`${plugin.name}/${mcpServer.name}`);
          if (status?.status === "failed") {
            const failure: PluginServerFailure = {
              plugin: plugin.name,
              server: mcpServer.name,
              problem: status.problem,
            };
            for (const projectId of plugin.enabledProjectIds) {
              const list = failuresByProject.get(projectId) ?? [];
              list.push(failure);
              failuresByProject.set(projectId, list);
            }
          } else if (status?.status === "needs-auth") {
            const notice: PluginServerAuthNotice = {
              plugin: plugin.name,
              server: mcpServer.name,
              problem: status.problem,
              hasGrant: status.hasGrant === true,
            };
            for (const projectId of plugin.enabledProjectIds) {
              const list = authNoticesByProject.get(projectId) ?? [];
              list.push(notice);
              authNoticesByProject.set(projectId, list);
            }
          }
        }
      }

      for (const [key, connection] of connections) {
        if (connection.extraSecrets === undefined || connection.extraSecrets.length === 0) continue;
        const pluginName = key.slice(0, key.indexOf("/"));
        pluginSecrets.set(pluginName, [
          ...(pluginSecrets.get(pluginName) ?? []),
          ...connection.extraSecrets,
        ]);
      }
      secretsByPlugin = pluginSecrets;
      disabledToolsByPlugin = nextDisabledTools;
      bindings.clear();
      for (const [name, binding] of nextBindings) bindings.set(name, binding);
      hookBindings.clear();
      for (const [key, binding] of nextHookBindings) hookBindings.set(key, binding);
      resourceBindings.clear();
      for (const [uri, binding] of nextResources) resourceBindings.set(uri, binding);
      serverSettings = new Map(plugins.map((p) => [p.name, p.serverSettings]));
      enabledProjects = new Map(
        plugins.map((plugin) => [plugin.name, new Set(plugin.enabledProjectIds)]),
      );
      const modelToolsByPlugin = new Map<string, Array<string>>();
      for (const [name, binding] of nextBindings) {
        if (
          isAppOnlyTool(binding.tool) ||
          disabledToolsByPlugin.get(binding.plugin)?.has(binding.tool.name)
        )
          continue;
        const list = modelToolsByPlugin.get(binding.plugin) ?? [];
        list.push(name);
        modelToolsByPlugin.set(binding.plugin, list);
      }
      const byProject = new Map<ProjectId, Array<PluginToolSummary>>();
      for (const plugin of plugins) {
        const toolNames = modelToolsByPlugin.get(plugin.name);
        if (toolNames === undefined || toolNames.length === 0) continue;
        const description = Result.isSuccess(plugin.definition)
          ? plugin.definition.success.description
          : undefined;
        const summary: PluginToolSummary = {
          plugin: plugin.name,
          ...(description === undefined ? {} : { description }),
          tools: toolNames,
        };
        for (const projectId of plugin.enabledProjectIds) {
          const list = byProject.get(projectId) ?? [];
          const tools = toolNames.filter((name) => {
            const binding = nextBindings.get(name);
            return (
              binding !== undefined &&
              pluginServerEnabled(plugin.serverSettings, binding.server, projectId)
            );
          });
          if (!tools.length) continue;
          list.push({ ...summary, tools });
          byProject.set(projectId, list);
        }
      }
      catalog.update(byProject);
      catalog.updateRuntime({
        servers: new Map(serverStatuses),
        oauthByServer: new Map(oauthByServer),
        problems: pluginProblems,
        failuresByProject,
        authNoticesByProject,
      });

      // Registering an existing name replaces it; a name no longer bound stays hidden and uncallable.
      for (const [name, { tool, effectiveDescription }] of nextBindings) {
        // oxlint-disable-next-line t3code/no-raw-mcp-registration -- Gated per project, as above.
        yield* server.addTool({
          tool: new McpSchema.Tool({
            ...tool,
            name,
            ...(effectiveDescription === undefined ? {} : { description: effectiveDescription }),
          }),
          annotations: Context.make(McpSchema.EnabledWhen, () => {
            const binding = bindings.get(name);
            return !isReadOnlyDenied(binding) && isToolEnabled(binding);
          }),
          handle: (payload: unknown) =>
            Effect.suspend(() => {
              const binding = bindings.get(name);
              if (binding === undefined || !isOnHere(binding.plugin)) {
                return Effect.succeed(
                  failedCall(`${name} is not available; its plugin is off for this project.`),
                );
              }
              if (isReadOnlyDenied(binding)) {
                return Effect.succeed(
                  failedCall(`${name} is not available to read-only credentials.`),
                );
              }
              if (!isToolEnabled(binding)) {
                return Effect.succeed(
                  failedCall(`${name} is turned off for plugin "${binding.plugin}".`),
                );
              }
              return callPluginTool(
                binding,
                name,
                payload,
                secretsByPlugin.get(binding.plugin) ?? [],
              ).pipe(
                Effect.catch((error) =>
                  Effect.succeed(
                    failedCall(
                      `Plugin "${binding.plugin}" could not run ${binding.tool.name}: ${error.message}`,
                    ),
                  ),
                ),
              );
            }),
        });
      }
      for (const [uri, { resource }] of nextResources) {
        // oxlint-disable-next-line t3code/no-raw-mcp-registration -- Gated per project, as above.
        yield* server.addResource({
          resource,
          annotations: Context.make(McpSchema.EnabledWhen, () => {
            const binding = resourceBindings.get(uri);
            return binding !== undefined && isOnHere(binding.plugin, binding.server);
          }),
          handle: Effect.suspend(() => {
            const binding = resourceBindings.get(uri);
            return binding === undefined || !isOnHere(binding.plugin, binding.server)
              ? Effect.fail(new McpSchema.InternalError({ message: `${uri} is not served` }))
              : binding.client.readResource({ uri }).pipe(
                  Effect.mapError(
                    (error) =>
                      new McpSchema.InternalError({
                        message: redactSecrets(
                          error.message,
                          secretsByPlugin.get(binding.plugin) ?? [],
                        ),
                      }),
                  ),
                );
          }),
        });
      }
      yield* server.notifications["notifications/tools/list_changed"]({});
      if (nextResources.size > 0)
        yield* server.notifications["notifications/resources/list_changed"]({});

      for (const { plugin, problem } of problems) {
        yield* Effect.logWarning(`Fide plugin "${plugin}" ${problem}`);
      }
    });

    const sync = lock.withPermits(1)(syncUnlocked);
    triggerSync = () => sync;

    const retry = (pluginName?: string) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          if (pluginName !== undefined) {
            const prefix = `${pluginName}/`;
            for (const [key, connection] of connections) {
              if (key.startsWith(prefix)) {
                connections.delete(key);
                serverStatuses.delete(key);
                yield* Scope.close(connection.scope, Exit.void);
              }
            }
          }
          yield* syncUnlocked;
        }),
      );

    catalog.setReadViewHandler(
      Effect.fn("PluginTools.readView")(function* (plugin, server, uri) {
        const connection = connections.get(`${plugin}/${server}`);
        if (!connection)
          return yield* new FidePluginError({
            message:
              catalog.serverStatus(plugin, server)?.status === "needs-auth"
                ? `Sign in to ${server} in Tools and reopen this view.`
                : `Connect ${server} in Tools and reopen this view.`,
          });
        const result = yield* connection.client.readResource({ uri }).pipe(
          Effect.timeout("30 seconds"),
          Effect.mapError(
            (cause) =>
              new FidePluginError({
                message: `Could not read ${uri} from ${server}: ${redactSecrets(String(cause), secretsByPlugin.get(plugin) ?? [])}`,
              }),
          ),
        );
        const resource = result.contents.find((item) => item.uri === uri);
        if (
          !resource ||
          !("text" in resource) ||
          typeof resource.text !== "string" ||
          resource.mimeType?.split(";")[0] !== "text/html"
        )
          return yield* new FidePluginError({
            message: `Expected an HTML text resource at ${uri}.`,
          });
        return resource.text;
      }),
    );
    catalog.setCallToolHandler(
      Effect.fn("PluginTools.callTool")(function* (plugin, toolName, args, viewServer) {
        const binding = bindings.get(pluginToolName(plugin, toolName));
        if (binding === undefined || binding.plugin !== plugin || binding.tool.name !== toolName) {
          return yield* new FidePluginError({
            message: `Tool "${toolName}" is not currently connected. Make sure plugin "${plugin}" is enabled on at least one project.`,
          });
        }
        if (viewServer !== undefined) {
          const visibility = (binding.tool._meta as { ui?: { visibility?: unknown } } | undefined)
            ?.ui?.visibility;
          if (
            connections.get(`${plugin}/${viewServer}`)?.client !== binding.client ||
            (visibility !== undefined &&
              (!Array.isArray(visibility) || !visibility.includes("app")))
          )
            return yield* new FidePluginError({
              message: "This connection does not offer the tool to plugin views.",
            });
        }
        const secrets = secretsByPlugin.get(plugin) ?? [];
        const started = performance.now();
        const result = yield* callPluginTool(
          binding,
          pluginToolName(plugin, toolName),
          args,
          secrets,
        ).pipe(
          Effect.mapError((error) => new FidePluginError({ message: error.message })),
          Effect.timeoutOrElse({
            duration: Duration.seconds(30),
            orElse: () =>
              Effect.fail(new FidePluginError({ message: "MCP tool did not answer within 30s." })),
          }),
        );
        return toInteractiveToolResult(result, started);
      }),
    );
    catalog.setCallHookToolHandler(
      Effect.fn("PluginTools.callHookTool")(function* (call) {
        const binding = hookBindings.get(`${call.plugin}/${call.server}/${call.tool}`);
        if (binding === undefined) {
          return yield* new FidePluginError({
            message: `Tool "${call.tool}" on server "${call.server}" of plugin "${call.plugin}" is not connected.`,
          });
        }
        const secrets = secretsByPlugin.get(call.plugin) ?? [];
        const result = yield* callPluginTool(
          binding,
          `${call.plugin}/${call.server}/${call.tool}`,
          call.input,
          secrets,
        ).pipe(Effect.mapError((error) => new FidePluginError({ message: error.message })));
        const text = result.content
          .flatMap((item) => (item.type === "text" ? [item.text] : []))
          .join("\n");
        return {
          isError: result.isError === true,
          text: result.isError === true ? redactSecrets(text, secrets) : text,
        };
      }),
    );
    catalog.setRetryHandler(retry);
    catalog.setSyncHandler(() => sync);
    catalog.setDisconnectHandler(disconnectServer);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        catalog.setReadViewHandler(undefined);
        catalog.setCallToolHandler(undefined);
        catalog.setCallHookToolHandler(undefined);
        catalog.setRetryHandler(() => Effect.void);
        catalog.setSyncHandler(() => Effect.void);
        catalog.setDisconnectHandler(() => Effect.void);
      }).pipe(
        Effect.andThen(
          Effect.forEach(
            connections.values(),
            (connection) => Scope.close(connection.scope, Exit.void),
            { discard: true },
          ),
        ),
      ),
    );
    // Start without waiting on plugin servers, so a slow one never delays the environment.
    yield* Effect.forkScoped(sync);
    yield* record.changes.pipe(
      Stream.runForEach(() => sync),
      Effect.forkScoped,
    );
    return PluginTools.of({ sync, retry });
  }),
).pipe(Layer.provide(PluginOAuth.layer), Layer.provide(PluginToolCatalog.layer));
