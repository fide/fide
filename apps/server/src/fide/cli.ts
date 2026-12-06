// @effect-diagnostics nodeBuiltinImport:off -- CLI entrypoint boundary.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// T3's CLI finds its OAuth host by decoding a Clerk-format publishable key (base64 of `<host>$`).
const FIDE_OAUTH_HOST = "auth.fide.work";

export const FIDE_DEFAULT_PORT = 3774;

// Unit tests exercise upstream behavior, so this stays off until the program entry calls
// `applyFideCliDefaults()`. Read it only at call time: the launcher path in `bin.ts` and the
// `binMain` bundle each hold their own copy of this module and each apply the defaults.
let fideCliActive = false;

/**
 * Switches names, port and service identity to Fide's. The service launcher in `bin.ts` calls only
 * this: it must keep the `T3CODE_HOME` its unit sets, which `applyFideCliDefaults` would overwrite.
 */
export function enableFideIdentity(): void {
  fideCliActive = true;
}

/** Test hook to restore the upstream T3 values after `enableFideIdentity()`. */
export function setFideCliActiveForTest(active: boolean): void {
  fideCliActive = active;
}

/** Preferred port when neither `--port` nor `T3CODE_PORT` was explicitly set. */
export function resolveDefaultPort(upstreamDefault: number): number {
  return fideCliActive ? FIDE_DEFAULT_PORT : upstreamDefault;
}

export function cliBinaryName(): "fide" | "t3" {
  return fideCliActive ? "fide" : "t3";
}

/** Tells clients this is a Fide server, so they compare it against Fide's CLI release feed. */
export function fideServerCapabilities(): { readonly fideServer?: true } {
  return fideCliActive ? { fideServer: true } : {};
}

export function bootServiceIdentity(): {
  readonly name: string;
  readonly launchdLabel: string;
  readonly description: string;
} {
  return fideCliActive
    ? {
        name: "fide",
        launchdLabel: "work.fide.code.service",
        description: "Fide server",
      }
    : {
        name: "t3code",
        launchdLabel: "com.t3tools.t3code.service",
        description: "T3 Code server",
      };
}

/**
 * Matches ExternalLauncher's graphical-session check so headless Linux terminals without SSH env
 * vars (such as T3 Code terminals, tmux, or containers) use the device-code flow instead of loopback.
 */
export function isHeadlessCliSession(
  platform: NodeJS.Platform,
  env: {
    readonly sshConnection?: string | undefined;
    readonly sshTty?: string | undefined;
    readonly display?: string | undefined;
    readonly waylandDisplay?: string | undefined;
    readonly wslDistroName?: string | undefined;
    readonly wslInterop?: string | undefined;
    readonly container?: string | undefined;
  },
): boolean {
  const has = (value: string | undefined) => value !== undefined && value.trim().length > 0;
  if (has(env.sshConnection) || has(env.sshTty)) return true;
  if (platform !== "linux") return false;
  const isWsl = (has(env.wslDistroName) || has(env.wslInterop)) && !has(env.container);
  if (isWsl) return false;
  return !has(env.display) && !has(env.waylandDisplay);
}

// T3 reads these names, and stock `t3` servers read only these, so `fide` fills them in.
const FIDE_ENV_DEFAULTS: Readonly<Record<string, string>> = {
  T3CODE_RELAY_URL: "https://relay.fide.work",
  T3CODE_HOSTED_APP_URL: "https://fide.work",
  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "fide-cli",
  T3CODE_CLERK_PUBLISHABLE_KEY: `pk_live_${Buffer.from(`${FIDE_OAUTH_HOST}$`).toString("base64")}`,
  T3CODE_TELEMETRY_ENABLED: "false",
};

// The names a `fide` user may set, and the T3 name each one replaces.
const FIDE_ENV_OVERRIDES: Readonly<Record<string, string>> = {
  FIDE_HOST: "T3CODE_HOST",
  FIDE_PORT: "T3CODE_PORT",
  FIDE_RELAY_URL: "T3CODE_RELAY_URL",
  FIDE_HOSTED_APP_URL: "T3CODE_HOSTED_APP_URL",
  FIDE_TELEMETRY_ENABLED: "T3CODE_TELEMETRY_ENABLED",
  FIDE_ENVIRONMENT_LABEL: "T3CODE_ENVIRONMENT_LABEL",
};

/**
 * Points every invocation at Fide instead of stock T3 Code: `~/.fide` state, the Fide relay and
 * sign-in, and no upstream telemetry. `FIDE_HOME` wins. A `T3CODE_HOME` inside `~/.t3` is ignored,
 * because T3 Code exports its home to child shells and `fide` must never write there; any other
 * `T3CODE_HOME` is a home Fide's own launchers, services or tests chose, so it is kept.
 */
export function applyFideCliDefaults(
  env: Record<string, string | undefined> = process.env,
  homeDir = NodeOS.homedir(),
): void {
  enableFideIdentity();
  const inherited = env.T3CODE_HOME?.trim();
  const stockHome = NodePath.join(homeDir, ".t3");
  const isStockHome =
    inherited !== undefined &&
    (NodePath.resolve(inherited) === stockHome ||
      NodePath.resolve(inherited).startsWith(stockHome + NodePath.sep));
  env.T3CODE_HOME =
    env.FIDE_HOME?.trim() ||
    (inherited && !isStockHome ? inherited : NodePath.join(homeDir, ".fide"));
  for (const [fideName, t3Name] of Object.entries(FIDE_ENV_OVERRIDES)) {
    const value = env[fideName]?.trim();
    if (value) env[t3Name] = value;
  }
  for (const [name, value] of Object.entries(FIDE_ENV_DEFAULTS)) {
    if (!env[name]?.trim()) env[name] = value;
  }
}
