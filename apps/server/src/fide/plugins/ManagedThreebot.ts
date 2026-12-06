// @effect-diagnostics nodeBuiltinImport:off -- Manages 0600 local token files for Fide's managed Threebot plugin.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  AuthStandardClientScopes,
  activeFidePluginInputs,
  type AuthSessionId,
  type FidePluginSource,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import type { HttpServer } from "effect/http";

import type * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import type { PluginDefinition } from "./PluginManifest.ts";
import type { InputValues } from "./PluginRecord.ts";

export const MANAGED_THREEBOT_PLUGIN_NAME = "threebot";
export const MANAGED_THREEBOT_SERVER_NAME = "threebot";
export const MANAGED_THREEBOT_SUBJECT = "fide-managed-threebot";
const MANAGED_THREEBOT_SESSION_TTL = Duration.days(30);
const TOKEN_FILE_PREFIX = "managed-threebot-";
const TOKEN_FILE_SUFFIX = ".token";

export const MANAGED_THREEBOT_ENV_KEYS = {
  T3_URL: "FIDE_MANAGED_THREEBOT_T3_URL",
  T3_TOKEN_FILE: "FIDE_MANAGED_THREEBOT_T3_TOKEN_FILE",
  T3_CLI: "FIDE_MANAGED_THREEBOT_T3_CLI",
} as const;

const RESERVED_MANAGED_ENV_KEYS = new Set<string>([
  MANAGED_THREEBOT_ENV_KEYS.T3_URL,
  MANAGED_THREEBOT_ENV_KEYS.T3_TOKEN_FILE,
  MANAGED_THREEBOT_ENV_KEYS.T3_CLI,
  "T3_URL",
  "T3_TOKEN",
  "T3_TOKEN_FILE",
  "T3_CLI",
]);

// Narrow host environment allowlist passed to managed Threebot's stdio MCP runner so unrelated
// parent tokens and provider keys stay out of both the runner and its child Threebot gateway.
const MANAGED_HOST_ENV_KEYS = [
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

export interface ManagedThreebotWiring {
  readonly t3Url: string;
  readonly tokenFile: string;
  readonly token: string;
  readonly sessionId: AuthSessionId;
  readonly t3Cli?: string;
}

/**
 * True only when the installed plugin is `threebot`, the server is `threebot`, and its active
 * `mode` input resolves to `"managed"`.
 */
export const isManagedThreebotRequested = (
  pluginName: string,
  serverName: string,
  definition: PluginDefinition,
  inputs: InputValues,
): boolean => {
  if (pluginName !== MANAGED_THREEBOT_PLUGIN_NAME || serverName !== MANAGED_THREEBOT_SERVER_NAME) {
    return false;
  }
  return activeFidePluginInputs(definition.inputs, inputs).mode === "managed";
};

/**
 * Gates private local Fide session minting strictly to Fide's own Threebot plugin folder or a
 * local environment folder install — never arbitrary third-party GitHub plugins.
 */
export const isTrustedManagedThreebotSource = (source: FidePluginSource | undefined): boolean => {
  if (source === undefined) return true;
  if (source.kind !== "github") return false;
  const repo = source.repository.toLowerCase();
  if (repo === "fide/fide" && source.path === "plugins/threebot") {
    return true;
  }
  if (
    repo === "fide/plugins" &&
    (source.path === "plugins/threebot" || source.path === "threebot")
  ) {
    return true;
  }
  return false;
};

/**
 * Resolves a strictly loopback HTTP origin for the local Fide server. Refuses non-loopback
 * addresses and unavailable HTTP servers rather than guessing a default port.
 */
export const resolveManagedThreebotLoopbackUrl = (
  httpServer: Option.Option<HttpServer.HttpServer["Service"]>,
): Result.Result<string, string> => {
  if (Option.isNone(httpServer)) {
    return Result.fail(
      "cannot start managed Threebot because the local Fide HTTP server is unavailable",
    );
  }
  const address = httpServer.value.address;
  if (address._tag !== "InetAddressV4" && address._tag !== "InetAddressV6") {
    return Result.fail(
      "cannot start managed Threebot because the local Fide server is not bound to a loopback TCP port",
    );
  }
  const port = address.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Result.fail(
      `cannot start managed Threebot because the local Fide server port (${String(port)}) is invalid`,
    );
  }
  if (address._tag === "InetAddressV4") {
    const host = NetAddress.isUnspecified(address.address)
      ? "127.0.0.1"
      : NetAddress.formatIp(address.address);
    if (!host.startsWith("127.")) {
      return Result.fail(
        `cannot start managed Threebot because the local Fide server address (${host}) is not loopback`,
      );
    }
    return Result.succeed(`http://${host}:${port}`);
  }
  if (NetAddress.isUnspecified(address.address)) {
    return Result.succeed(`http://127.0.0.1:${port}`);
  }
  const ip = NetAddress.formatIp(address.address).toLowerCase();
  if (ip === "::1") {
    return Result.succeed(`http://[::1]:${port}`);
  }
  if (ip.startsWith("::ffff:127.")) {
    return Result.succeed(`http://${ip.slice("::ffff:".length)}:${port}`);
  }
  return Result.fail(
    `cannot start managed Threebot because the local Fide server address (${ip}) is not loopback`,
  );
};

export const managedThreebotRuntimeDir = (stateDir: string): string =>
  NodePath.join(stateDir, "fide", "runtime");

/** Removes orphaned managed Threebot token files left over from an unclean server exit. */
export const cleanupStaleManagedThreebotTokens = (stateDir: string): Effect.Effect<void> =>
  Effect.promise(async () => {
    try {
      const dir = managedThreebotRuntimeDir(stateDir);
      const entries = await NodeFSP.readdir(dir);
      await Promise.all(
        entries
          .filter((name) => name.startsWith(TOKEN_FILE_PREFIX) && name.endsWith(TOKEN_FILE_SUFFIX))
          .map((name) => NodeFSP.rm(NodePath.join(dir, name), { force: true })),
      );
    } catch {
      // Directory may not exist yet on first run.
    }
  });

const resolveT3Cli = Effect.fn("ManagedThreebot.resolveT3Cli")(function* (invokedAsInput: string) {
  const invokedAs = invokedAsInput.trim();
  if (!invokedAs) return undefined;
  const base = NodePath.basename(invokedAs).toLowerCase();
  if (base === "fide" || base === "fide.exe" || base === "t3" || base === "t3.exe") {
    if (!NodePath.isAbsolute(invokedAs)) return invokedAs;
    const executable = yield* Effect.promise(() =>
      NodeFSP.access(invokedAs, NodeFS.constants.X_OK).then(
        () => true,
        () => false,
      ),
    );
    return executable ? invokedAs : undefined;
  }
  return undefined;
});

/**
 * Builds the allowlisted child environment for managed Threebot's stdio server. Manifest values
 * cannot override the private server-managed `FIDE_MANAGED_THREEBOT_*` or `T3_*` keys.
 */
export const managedThreebotChildEnv = (
  hostEnv: NodeJS.ProcessEnv,
  manifestEnv: Readonly<Record<string, string>>,
  wiring: Pick<ManagedThreebotWiring, "t3Url" | "tokenFile" | "t3Cli">,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const key of MANAGED_HOST_ENV_KEYS) {
    const value = hostEnv[key];
    if (value !== undefined) out[key] = value;
  }
  for (const [key, value] of Object.entries(manifestEnv)) {
    if (RESERVED_MANAGED_ENV_KEYS.has(key)) continue;
    out[key] = value;
  }
  out[MANAGED_THREEBOT_ENV_KEYS.T3_URL] = wiring.t3Url;
  out[MANAGED_THREEBOT_ENV_KEYS.T3_TOKEN_FILE] = wiring.tokenFile;
  if (wiring.t3Cli !== undefined) {
    out[MANAGED_THREEBOT_ENV_KEYS.T3_CLI] = wiring.t3Cli;
  }
  return out;
};

/**
 * Mints a dedicated loopback bearer session for managed Threebot, writes it to a `0600` token
 * file inside `<stateDir>/fide/runtime/`, and guarantees revocation + file deletion when the
 * connection scope closes (disable, mode switch, uninstall, retry, failure, or shutdown).
 */
export const acquireManagedThreebotWiring = Effect.fn("ManagedThreebot.acquireWiring")(
  function* (options: {
    readonly stateDir: string;
    readonly environmentAuth: Option.Option<EnvironmentAuth.EnvironmentAuth["Service"]>;
    readonly httpServer: Option.Option<HttpServer.HttpServer["Service"]>;
    readonly invokedAs?: string;
  }): Effect.fn.Return<ManagedThreebotWiring, string, Scope.Scope> {
    if (Option.isNone(options.environmentAuth)) {
      return yield* Effect.fail(
        "cannot start managed Threebot because local server authentication is unavailable",
      );
    }
    const urlResult = resolveManagedThreebotLoopbackUrl(options.httpServer);
    if (Result.isFailure(urlResult)) {
      return yield* Effect.fail(urlResult.failure);
    }
    const auth = options.environmentAuth.value;
    const t3Url = urlResult.success;
    const t3Cli = yield* resolveT3Cli(options.invokedAs ?? (yield* HostProcess.InvokedAs));
    const runtimeDir = managedThreebotRuntimeDir(options.stateDir);
    const tokenFile = NodePath.join(
      runtimeDir,
      `${TOKEN_FILE_PREFIX}${NodeCrypto.randomBytes(12).toString("hex")}${TOKEN_FILE_SUFFIX}`,
    );

    const issued = yield* Effect.acquireRelease(
      auth
        .issueSession({
          ttl: MANAGED_THREEBOT_SESSION_TTL,
          subject: MANAGED_THREEBOT_SUBJECT,
          label: "Managed Threebot plugin",
          scopes: AuthStandardClientScopes,
        })
        .pipe(Effect.mapError(() => "could not issue a local Fide session for managed Threebot")),
      (session) => auth.revokeSession(session.sessionId).pipe(Effect.ignore),
    );

    yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          await NodeFSP.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
          await NodeFSP.chmod(runtimeDir, 0o700).catch(() => {});
          await NodeFSP.writeFile(tokenFile, `${issued.token}\n`, { mode: 0o600, flag: "wx" });
          await NodeFSP.chmod(tokenFile, 0o600);
        },
        catch: () => "could not write the managed Threebot session token file",
      }),
      () => Effect.promise(() => NodeFSP.rm(tokenFile, { force: true }).catch(() => {})),
    );

    return {
      t3Url,
      tokenFile,
      token: issued.token,
      sessionId: issued.sessionId,
      ...(t3Cli === undefined ? {} : { t3Cli }),
    };
  },
);
