// oxlint-disable effecttsgo/node-builtin-import -- Native provider configuration files belong to the host.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  FidePluginError,
  type FideNativeMcpConfigIssue,
  type FideNativeMcpServer,
  type FidePluginsInspectNativeMcpInput,
  type McpServerTransport,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parse as parseJson, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { redactSecrets } from "./PluginToolMiddleware.ts";

export interface NativeMcpOptions {
  readonly homeDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly projectRoot?: string | undefined;
}

type Candidate = Pick<FideNativeMcpServer, "provider" | "filePath" | "scope" | "format"> & {
  readonly parent: readonly string[];
  readonly claudeLock: boolean;
  readonly projectRoot?: string | undefined;
};

export const nativeMcpCandidates = (options: NativeMcpOptions): Candidate[] => {
  const { homeDir = NodeOS.homedir(), env = process.env, projectRoot } = options;
  const home = (...parts: string[]) => NodePath.join(homeDir, ...parts);
  const candidates: Candidate[] = [];
  const add = (
    provider: Candidate["provider"],
    filePath: string,
    scope: Candidate["scope"],
    parent: readonly string[],
    claudeLock = false,
  ) => {
    const candidate: Candidate = {
      provider,
      filePath: NodePath.resolve(filePath),
      scope,
      parent,
      claudeLock,
      projectRoot: scope === "project" && !claudeLock ? projectRoot : undefined,
      format: provider === "codex" ? "toml" : "json",
    };
    if (
      !candidates.some(
        (other) =>
          other.provider === provider &&
          other.filePath === candidate.filePath &&
          samePath(other.parent, parent),
      )
    )
      candidates.push(candidate);
  };
  const claude = NodePath.join(env.CLAUDE_CONFIG_DIR || homeDir, ".claude.json");
  add("claude", claude, "user", ["mcpServers"], true);
  add("codex", NodePath.join(env.CODEX_HOME || home(".codex"), "config.toml"), "user", [
    "mcp_servers",
  ]);
  const openCode = (file: string, scope: Candidate["scope"]) => {
    add("opencode", file, scope, ["mcp"]);
    add("opencode", file, scope, ["mcp", "servers"]);
  };
  const openCodeDir =
    env.OPENCODE_CONFIG_DIR || NodePath.join(env.XDG_CONFIG_HOME || home(".config"), "opencode");
  for (const name of ["opencode.json", "opencode.jsonc"])
    openCode(NodePath.join(openCodeDir, name), "user");
  if (env.OPENCODE_CONFIG) openCode(env.OPENCODE_CONFIG, "user");
  add("cursor", NodePath.join(env.CURSOR_CONFIG_DIR || home(".cursor"), "mcp.json"), "user", [
    "mcpServers",
  ]);
  add("kiro", home(".kiro", "settings", "mcp.json"), "user", ["mcpServers"]);
  add("pi", NodePath.join(env.PI_CODING_AGENT_DIR || home(".pi", "agent"), "mcp.json"), "user", [
    "mcpServers",
  ]);
  for (const folder of ["antigravity", "config"])
    add("antigravity", home(".gemini", folder, "mcp_config.json"), "user", ["mcpServers"]);
  add("fx", NodePath.join(env.FX_HOME || home(".fx"), "mcp.json"), "user", ["mcpServers"]);
  if (projectRoot !== undefined) {
    const project = (...parts: string[]) => NodePath.join(projectRoot, ...parts);
    add("claude", claude, "project", ["projects", projectRoot, "mcpServers"], true);
    add("claude", project(".mcp.json"), "project", ["mcpServers"]);
    add("codex", project(".codex", "config.toml"), "project", ["mcp_servers"]);
    for (const file of ["opencode.json", "opencode.jsonc"]) {
      openCode(project(file), "project");
      openCode(project(".opencode", file), "project");
    }
    add("cursor", project(".cursor", "mcp.json"), "project", ["mcpServers"]);
    add("kiro", project(".kiro", "settings", "mcp.json"), "project", ["mcpServers"]);
    add("pi", project(".pi", "mcp.json"), "project", ["mcpServers"]);
  }
  return candidates;
};

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export const nativeMcpValue = (value: unknown, keys: readonly string[]): unknown => {
  for (const key of keys) {
    const parent = object(value);
    value = parent !== undefined && Object.hasOwn(parent, key) ? parent[key] : undefined;
  }
  return value;
};

const samePath = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);
const isPluginError = Schema.is(FidePluginError);
export const nativeMcpError = (message: string) => new FidePluginError({ message });
const missing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

export const parseNativeMcp = (text: string, format: Candidate["format"]) => {
  if (format === "toml") {
    try {
      return parseToml(text);
    } catch {
      throw nativeMcpError("Invalid TOML. Fix the syntax in the provider configuration.");
    }
  }
  const errors: ParseError[] = [];
  const value: unknown = parseJson(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || object(value) === undefined) {
    throw nativeMcpError(`Invalid JSON configuration at offset ${errors[0]?.offset ?? 0}.`);
  }
  return value;
};

export const readNativeMcpFile = async (candidate: Candidate) => {
  const realPath = await NodeFSP.realpath(candidate.filePath);
  if (candidate.projectRoot !== undefined) {
    const relative = NodePath.relative(await NodeFSP.realpath(candidate.projectRoot), realPath);
    if (
      NodePath.isAbsolute(relative) ||
      relative === ".." ||
      relative.startsWith(`..${NodePath.sep}`)
    ) {
      throw nativeMcpError("Project MCP configuration points outside the registered workspace.");
    }
  }
  if (!(await NodeFSP.stat(realPath)).isFile())
    throw nativeMcpError("Provider configuration must be a regular file.");
  const bytes = await NodeFSP.readFile(realPath);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw nativeMcpError("Provider configuration must contain valid UTF-8.");
  }
  return { realPath, bytes, text, parsed: parseNativeMcp(text, candidate.format) };
};

const hash = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  const record = object(value);
  if (record === undefined || value instanceof Date) return value;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonical(record[key])]),
  );
};
const plainReference = /^(?:(?:Bearer|Basic|Token) )?\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/u;
const variables = (value: unknown) =>
  Object.entries(object(value) ?? {}).flatMap(([name, value]) =>
    typeof value === "string" && name.trim()
      ? [{ name, value, sensitive: !plainReference.test(value) }]
      : [],
  );
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((part) => typeof part === "string");

const JSON_KNOWN_KEYS = new Set([
  "type",
  "command",
  "args",
  "env",
  "environment",
  "url",
  "serverUrl",
  "httpUrl",
  "headers",
  "disabled",
  "enabled",
]);
const CODEX_KNOWN_KEYS = new Set([
  "command",
  "args",
  "env",
  "env_vars",
  "url",
  "bearer_token_env_var",
  "http_headers",
  "env_http_headers",
  "enabled",
]);

const firstByName = <A extends { readonly name: string }>(
  entries: ReadonlyArray<A>,
  key: (name: string) => string = (name) => name,
) => {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const normalized = key(entry.name);
    if (seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
};

const normalize = (
  value: Record<string, unknown>,
  provider: Candidate["provider"],
): { readonly transport: McpServerTransport; readonly unsupported?: "sse" } | undefined => {
  const command =
    provider === "opencode" && strings(value.command) ? value.command[0] : value.command;
  const args =
    provider === "opencode" && strings(value.command) ? value.command.slice(1) : (value.args ?? []);
  if (value.type !== "remote" && typeof command === "string" && command.trim() && strings(args)) {
    const explicitEnv = variables(provider === "opencode" ? value.environment : value.env);
    const passedThrough =
      provider === "codex" && Array.isArray(value.env_vars)
        ? value.env_vars.flatMap((name) =>
            typeof name === "string" && name.trim()
              ? [{ name, value: `\${${name}:-}`, sensitive: false }]
              : [],
          )
        : [];
    return {
      transport: {
        type: "stdio",
        command,
        args,
        env: firstByName([...explicitEnv, ...passedThrough]),
      },
    };
  }
  if (provider === "opencode" && value.type === "local") return undefined;
  const url = value.url ?? value.serverUrl ?? value.httpUrl;
  if (typeof url !== "string" || !/^https?:$/u.test(URL.parse(url)?.protocol ?? ""))
    return undefined;
  const explicitHeaders = variables(
    value.headers ?? (provider === "codex" ? value.http_headers : undefined),
  );
  const bearer =
    provider === "codex" &&
    typeof value.bearer_token_env_var === "string" &&
    value.bearer_token_env_var.trim()
      ? [
          {
            name: "Authorization",
            value: `Bearer \${${value.bearer_token_env_var}}`,
            sensitive: false,
          },
        ]
      : [];
  const envHeaders =
    provider === "codex"
      ? Object.entries(object(value.env_http_headers) ?? {}).flatMap(([header, envVar]) =>
          typeof envVar === "string" && header.trim() && envVar.trim()
            ? [{ name: header, value: `\${${envVar}:-}`, sensitive: false }]
            : [],
        )
      : [];
  return {
    transport: {
      type: "http",
      url,
      headers: firstByName([...explicitHeaders, ...bearer, ...envHeaders], (header) =>
        header.toLowerCase(),
      ),
    },
    ...(value.type === "sse" ? { unsupported: "sse" as const } : {}),
  };
};

export const nativeMcpSecrets = (transport: McpServerTransport) => {
  if (transport.type === "stdio") return transport.env.map((entry) => entry.value);
  const url = new URL(transport.url);
  return [
    ...transport.headers.map((entry) => entry.value),
    url.username,
    url.password,
    ...url.searchParams.values(),
  ].filter(Boolean);
};

const redactNativeUrls = (text: string) =>
  text.replace(/https?:\/\/[^\s]+/giu, (url) => {
    const endpoint = URL.parse(url);
    return endpoint === null ? "[REDACTED URL]" : endpoint.origin + endpoint.pathname;
  });

const resolveEntry = (candidate: Candidate, parsed: unknown, name: string) => {
  const keyPath = [...candidate.parent, name];
  const value = object(nativeMcpValue(parsed, keyPath));
  const normalized = value === undefined ? undefined : normalize(value, candidate.provider);
  if (value === undefined || normalized === undefined) return undefined;
  const { transport, unsupported } = normalized;
  const summary =
    transport.type === "stdio"
      ? [transport.command, ...transport.args].map(redactNativeUrls).join(" ")
      : redactNativeUrls(transport.url);
  const secrets = nativeMcpSecrets(transport);
  const disabled =
    candidate.provider === "claude"
      ? nativeMcpValue(parsed, [...candidate.parent.slice(0, -1), "disabledMcpServers"])
      : undefined;
  const knownKeys = candidate.provider === "codex" ? CODEX_KNOWN_KEYS : JSON_KNOWN_KEYS;
  const droppedKeys = Object.keys(value).filter((key) => !knownKeys.has(key));
  const server: FideNativeMcpServer = {
    id: hash([candidate.provider, candidate.filePath, keyPath]),
    provider: candidate.provider,
    name,
    keyPath,
    filePath: candidate.filePath,
    format: candidate.format,
    scope: candidate.scope,
    transportType: transport.type,
    summary: redactSecrets(summary, secrets, 1),
    hasSecrets:
      secrets.length > 0 ||
      (transport.type === "stdio" ? transport.env.length : transport.headers.length) > 0,
    fingerprint: hash(canonical(value)),
    ...(value.enabled === false ||
    value.disabled === true ||
    (Array.isArray(disabled) && disabled.includes(name))
      ? { disabled: true }
      : {}),
    ...(droppedKeys.length > 0 ? { droppedKeys } : {}),
    ...(unsupported !== undefined ? { unsupported } : {}),
  };
  return { server, transport };
};

export const scanNativeMcp = Effect.fn("NativeMcpConfigs.scan")(function* (
  options: NativeMcpOptions,
) {
  return yield* Effect.promise(async () => {
    const entries: NonNullable<ReturnType<typeof resolveEntry>>[] = [];
    const issues: FideNativeMcpConfigIssue[] = [];
    const files = new Map<string, Awaited<ReturnType<typeof readNativeMcpFile>> | undefined>();
    for (const candidate of nativeMcpCandidates(options)) {
      const { filePath, provider } = candidate;
      const id = hash([provider, filePath]);
      if (!files.has(id)) {
        try {
          files.set(id, await readNativeMcpFile(candidate));
        } catch (error) {
          files.set(id, undefined);
          if (!missing(error))
            issues.push({
              provider,
              filePath,
              message: isPluginError(error)
                ? error.message
                : "Could not read provider configuration.",
            });
        }
      }
      const parsed = files.get(id)?.parsed;
      for (const name of Object.keys(object(nativeMcpValue(parsed, candidate.parent)) ?? {})) {
        const entry = resolveEntry(candidate, parsed, name);
        if (entry !== undefined) entries.push(entry);
      }
    }
    return { entries, issues };
  });
});

export const resolveNativeMcp = Effect.fn("NativeMcpConfigs.resolve")(function* (
  options: NativeMcpOptions,
  input: FidePluginsInspectNativeMcpInput & {
    readonly provider?: Candidate["provider"];
    readonly fingerprint?: string;
  },
) {
  const name = input.keyPath.at(-1);
  const candidate = nativeMcpCandidates(options).find(
    (candidate) =>
      candidate.filePath === input.filePath &&
      candidate.format === input.format &&
      (input.provider === undefined || candidate.provider === input.provider) &&
      samePath(candidate.parent, input.keyPath.slice(0, -1)),
  );
  if (name === undefined || candidate === undefined)
    return yield* nativeMcpError("Choose a server from an allowed native MCP configuration.");
  const file = yield* Effect.tryPromise({
    try: () => readNativeMcpFile(candidate),
    catch: (error) =>
      isPluginError(error)
        ? error
        : nativeMcpError("Could not read provider configuration. Refresh the native MCP list."),
  });
  const entry = resolveEntry(candidate, file.parsed, name);
  if (
    entry === undefined ||
    (input.fingerprint !== undefined && input.fingerprint !== entry.server.fingerprint)
  ) {
    return yield* nativeMcpError(
      "The native MCP entry changed or was removed. Refresh the list and try again.",
    );
  }
  return { ...entry, ...file, candidate };
});
