// Explicit table of public FIDE_* environment variables and the upstream T3CODE_* name each replaces.
// Shared by the CLI/server, desktop app, and docs rewrite so every surface stays aligned.
// Launcher-owned keys (T3CODE_BOOTSTRAP_FD, T3CODE_MODE, T3CODE_DESKTOP_*) stay unmapped.
export const FIDE_ENV_ALIASES: Readonly<Record<string, string>> = {
  // Core CLI, server, and background service
  FIDE_HOME: "T3CODE_HOME",
  FIDE_HOST: "T3CODE_HOST",
  FIDE_PORT: "T3CODE_PORT",
  FIDE_LAN: "T3CODE_LAN",
  FIDE_RELAY_URL: "T3CODE_RELAY_URL",
  FIDE_HOSTED_APP_URL: "T3CODE_HOSTED_APP_URL",
  FIDE_ENVIRONMENT_LABEL: "T3CODE_ENVIRONMENT_LABEL",
  FIDE_LOG_WS_EVENTS: "T3CODE_LOG_WS_EVENTS",

  // Provider check timeouts (Grok Build's provider ID is `cursor`)
  FIDE_CODEX_PROBE_TIMEOUT_MS: "T3CODE_CODEX_PROBE_TIMEOUT_MS",
  FIDE_CLAUDE_PROBE_TIMEOUT_MS: "T3CODE_CLAUDE_PROBE_TIMEOUT_MS",
  FIDE_GROK_PROBE_TIMEOUT_MS: "T3CODE_CURSOR_PROBE_TIMEOUT_MS",
  FIDE_ANTIGRAVITY_PROBE_TIMEOUT_MS: "T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS",
  FIDE_KIRO_PROBE_TIMEOUT_MS: "T3CODE_KIRO_PROBE_TIMEOUT_MS",
  FIDE_FX_PROBE_TIMEOUT_MS: "T3CODE_FX_PROBE_TIMEOUT_MS",
  FIDE_PI_PROBE_TIMEOUT_MS: "T3CODE_PI_PROBE_TIMEOUT_MS",
  FIDE_MUSE_PROBE_TIMEOUT_MS: "T3CODE_MUSE_PROBE_TIMEOUT_MS",
  FIDE_OPENCODE_PROBE_TIMEOUT_MS: "T3CODE_OPENCODE_PROBE_TIMEOUT_MS",
  FIDE_ACP_REGISTRY_PROBE_TIMEOUT_MS: "T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS",

  // Remote access, terminal, usage, workflows, handoffs, source control, and outside agents
  FIDE_PORT_DISCOVERY: "T3CODE_PORT_DISCOVERY",
  FIDE_SERVER_BROWSER_SANDBOX: "T3CODE_SERVER_BROWSER_SANDBOX",
  FIDE_TERMINAL_SHELL: "T3CODE_TERMINAL_SHELL",
  FIDE_HOST_ID: "T3CODE_HOST_ID",
  FIDE_WORKFLOWS: "T3CODE_WORKFLOWS",
  FIDE_CONTEXT_HANDOFF_TOKEN_CAP: "T3CODE_CONTEXT_HANDOFF_TOKEN_CAP",
  FIDE_GIT_PRESERVE_ASKPASS: "T3CODE_GIT_PRESERVE_ASKPASS",
  FIDE_BITBUCKET_ACCESS_TOKEN: "T3CODE_BITBUCKET_ACCESS_TOKEN",
  FIDE_BITBUCKET_EMAIL: "T3CODE_BITBUCKET_EMAIL",
  FIDE_BITBUCKET_API_TOKEN: "T3CODE_BITBUCKET_API_TOKEN",
  FIDE_FEATURE_FLAGS: "T3CODE_FEATURE_FLAGS",
  FIDE_MCP_WEBHOOK_ALLOWED_HOSTS: "T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS",

  // Telemetry and OTLP
  FIDE_TELEMETRY_ENABLED: "T3CODE_TELEMETRY_ENABLED",
  FIDE_TELEMETRY_HOST: "T3CODE_TELEMETRY_HOST",
  FIDE_TELEMETRY_KEY: "T3CODE_TELEMETRY_KEY",
  FIDE_TELEMETRY_FLUSH_BATCH_SIZE: "T3CODE_TELEMETRY_FLUSH_BATCH_SIZE",
  FIDE_TELEMETRY_MAX_BUFFERED_EVENTS: "T3CODE_TELEMETRY_MAX_BUFFERED_EVENTS",
  FIDE_RELAY_CLIENT_OTLP_TRACES_URL: "T3CODE_RELAY_CLIENT_OTLP_TRACES_URL",
  FIDE_RELAY_CLIENT_OTLP_TRACES_DATASET: "T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET",
  FIDE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN",
  FIDE_OTEL_SDK_DISABLED: "T3CODE_OTEL_SDK_DISABLED",
  FIDE_OTLP_HEADERS: "T3CODE_OTLP_HEADERS",
  FIDE_OTLP_PROTOCOL: "T3CODE_OTLP_PROTOCOL",
  FIDE_OTLP_TRACES_URL: "T3CODE_OTLP_TRACES_URL",
  FIDE_OTLP_METRICS_URL: "T3CODE_OTLP_METRICS_URL",
  FIDE_OTLP_LOGS_URL: "T3CODE_OTLP_LOGS_URL",
  FIDE_TRACE_FILE: "T3CODE_TRACE_FILE",
  FIDE_TRACE_MAX_BYTES: "T3CODE_TRACE_MAX_BYTES",
  FIDE_TRACE_MAX_FILES: "T3CODE_TRACE_MAX_FILES",
  FIDE_TRACE_MIN_LEVEL: "T3CODE_TRACE_MIN_LEVEL",
  FIDE_TRACE_TIMING_ENABLED: "T3CODE_TRACE_TIMING_ENABLED",
};

export const T3CODE_TO_FIDE_ENV: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(FIDE_ENV_ALIASES).map(([fideName, t3Name]) => [t3Name, fideName]),
);

const T3CODE_ENV_NAME_PATTERN = /\bT3CODE_[A-Z0-9_]+\b/g;

/**
 * Copies non-empty mapped `FIDE_*` variables onto their upstream `T3CODE_*` counterparts.
 * When both spellings are set, `FIDE_*` wins.
 */
export function applyFideEnvOverrides(
  env: Record<string, string | undefined>,
  options?: { readonly includeHome?: boolean },
): void {
  const includeHome = options?.includeHome ?? true;
  for (const [fideName, t3Name] of Object.entries(FIDE_ENV_ALIASES)) {
    if (!includeHome && fideName === "FIDE_HOME") continue;
    const value = env[fideName]?.trim();
    if (value) env[t3Name] = value;
  }
}

/** Appends mapped `FIDE_*` counterparts for every `T3CODE_*` name in `names`, without duplicates. */
export function withFideEnvAliases(names: ReadonlyArray<string>): ReadonlyArray<string> {
  const result: Array<string> = [];
  const seen = new Set<string>();
  const add = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    result.push(name);
  };
  for (const name of names) {
    add(name);
    const fideName = T3CODE_TO_FIDE_ENV[name];
    if (fideName) add(fideName);
  }
  return result;
}

/** Rewrites mapped `T3CODE_*` environment variable names in text to their `FIDE_*` counterparts. */
export function rebrandT3CodeEnvNames(text: string): string {
  return text.replace(T3CODE_ENV_NAME_PATTERN, (match) => T3CODE_TO_FIDE_ENV[match] ?? match);
}
