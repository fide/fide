import {
  FIDE_PLUGIN_HOOK_EVENTS,
  FidePluginConnectionDependency,
  FidePluginHook,
  FidePluginView,
  FidePluginInputSpec,
  type FidePluginExecutionTier,
  type FidePluginSkippedItem,
} from "@t3tools/contracts";
import { readMcpAppCsp } from "@t3tools/shared/mcpApp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseYaml } from "yaml";

import { hookInputProblem } from "./PluginHookEvents.ts";

const pluginSchemaUrl = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const mcpSchemaUrl = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const fideExtensionKey = "work.fide";
const nameFormat = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const inputKeyFormat = /^[A-Za-z_][A-Za-z0-9_]*$/;
const knownPluginFields = new Set([
  "$schema",
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
]);

export class PluginManifestError extends Schema.TaggedError<PluginManifestError>()(
  "PluginManifestError",
  {
    /** Absolute path of the file or folder that needs fixing. */
    file: Schema.String,
    /** What is wrong and what to change. */
    problem: Schema.String,
  },
) {
  override get message(): string {
    return `${this.file}: ${this.problem}`;
  }
}

const claudePlaceholders = /^(?:CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|user_config\..+)$/;
const claudeOAuthHonoredKeys = new Set([
  "clientId",
  "clientSecret",
  "scopes",
  "authServerMetadataUrl",
]);

/**
 * What a Claude `.mcp.json` server relies on that Fide would otherwise drop silently: unrecognized
 * OAuth fields (such as `callbackPort`), header helpers, and `${VAR}` references to the host
 * environment, which Fide doesn't expand.
 */
const claudeServerUnhonored = (raw: unknown): string[] => {
  if (!isObject(raw)) return [];
  const found: string[] = [];
  const isRemote = raw.type === "http" || raw.type === "sse";
  if ("oauth" in raw) {
    if (!isRemote || !isObject(raw.oauth)) {
      found.push("oauth");
    } else {
      for (const key of Object.keys(raw.oauth)) {
        if (!claudeOAuthHonoredKeys.has(key)) found.push(`oauth.${key}`);
      }
    }
  }
  if ("headersHelper" in raw) found.push("headersHelper");
  const strings: unknown[] = [raw.command, raw.cwd, raw.url];
  if (Array.isArray(raw.args)) strings.push(...raw.args);
  for (const record of [raw.env, raw.headers]) {
    if (isObject(record)) strings.push(...Object.values(record));
  }
  if (isRemote && isObject(raw.oauth)) {
    strings.push(raw.oauth.clientId, raw.oauth.clientSecret, raw.oauth.authServerMetadataUrl);
    if (typeof raw.oauth.scopes === "string") strings.push(raw.oauth.scopes);
    else if (Array.isArray(raw.oauth.scopes)) strings.push(...raw.oauth.scopes);
  }
  for (const value of strings) {
    if (typeof value !== "string") continue;
    for (const [whole, inner] of value.matchAll(/\$\{([^}]*)\}/g)) {
      if (!claudePlaceholders.test(inner ?? "") && !found.includes(whole)) found.push(whole);
    }
  }
  return found;
};

/** Whether a folder-relative path climbs out of its folder by its own `..` segments. */
const leavesFolder = (relative: string) => {
  let depth = 0;
  for (const segment of relative.split("/")) {
    if (segment === "..") depth -= 1;
    else if (segment !== "" && segment !== ".") depth += 1;
    if (depth < 0) return true;
  }
  return false;
};

const InputSpec = FidePluginInputSpec;
export type InputSpec = FidePluginInputSpec;

const PluginName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
  Schema.isPattern(nameFormat),
);

const AgentPluginsManifest = Schema.Struct({
  $schema: Schema.Literal(pluginSchemaUrl),
  name: PluginName,
  version: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      email: Schema.optionalKey(Schema.String),
      url: Schema.optionalKey(Schema.String),
    }),
  ),
  homepage: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
  license: Schema.optionalKey(Schema.String),
  keywords: Schema.optionalKey(Schema.Array(Schema.String)),
  extensions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown)),
  ),
});

const FideServerAuth = Schema.Struct({
  clientId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  clientSecret: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  scopes: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMinLength(1)))),
  authServerMetadataUrl: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
});

const FideExtension = Schema.Struct({
  inputs: Schema.optionalKey(Schema.Record(Schema.String, InputSpec)),
  connections: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  views: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  // Each entry is checked against `FidePluginHook` below, so a bad one gets its own message.
  hooks: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  mcpServers: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
        headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
        url: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
        tools: Schema.optionalKey(Schema.Array(Schema.String)),
        auth: Schema.optionalKey(FideServerAuth),
      }),
    ),
  ),
});

const ClaudeServerOAuth = Schema.Struct({
  clientId: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  clientSecret: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  scopes: Schema.optionalKey(
    Schema.Union([
      Schema.String.check(Schema.isMinLength(1)),
      Schema.Array(Schema.String.check(Schema.isMinLength(1))),
    ]),
  ),
  authServerMetadataUrl: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
});

const stdioFields = {
  command: Schema.String.check(Schema.isMinLength(1)),
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  cwd: Schema.optionalKey(Schema.String),
};
const remoteFields = {
  url: Schema.String.check(Schema.isMinLength(1)),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
};
const claudeRemoteFields = {
  ...remoteFields,
  oauth: Schema.optionalKey(ClaudeServerOAuth),
};

const AgentPluginsMcpServer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("stdio"), ...stdioFields }),
  Schema.Struct({ type: Schema.Literals(["streamable-http", "sse"]), ...remoteFields }),
]);

const ClaudeManifest = Schema.Struct({
  name: PluginName,
  version: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  userConfig: Schema.optionalKey(Schema.Record(Schema.String, InputSpec)),
});

const ClaudeMcpServer = Schema.Union([
  Schema.Struct({ type: Schema.optionalKey(Schema.Literal("stdio")), ...stdioFields }),
  Schema.Struct({ type: Schema.Literals(["http", "sse"]), ...claudeRemoteFields }),
]);

const headerNameFormat = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const validateHeaders = (
  headers: Readonly<Record<string, string>>,
  label: string,
): string | undefined => {
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(headers)) {
    if (!headerNameFormat.test(key)) {
      return `${label}.headers has invalid header name ${show(key)}; use valid HTTP header token characters`;
    }
    const lower = key.toLowerCase();
    if (seen.has(lower)) {
      return `${label}.headers defines duplicate header "${lower}" (header names are case-insensitive); keep only one`;
    }
    seen.add(lower);
    if (/[\r\n\0]/.test(value)) {
      return `${label}.headers.${key} contains a line break or null character; remove it`;
    }
  }
  return undefined;
};

const SkillFrontmatter = Schema.Struct({
  name: Schema.String,
  description: Schema.String.check(Schema.isMinLength(1)),
});

export interface PluginSkill {
  readonly name: string;
  readonly description: string;
  /** Absolute path of the skill's SKILL.md. */
  readonly file: string;
}

export type PluginMcpServer =
  | {
      readonly name: string;
      readonly transport: "stdio";
      readonly command: string;
      readonly args: readonly string[];
      readonly env: Readonly<Record<string, string>>;
      readonly cwd?: string;
    }
  | {
      readonly name: string;
      readonly transport: "streamable-http" | "sse";
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

export interface PluginServerAuth {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly scopes?: readonly string[];
  readonly authServerMetadataUrl?: string;
}

/**
 * A plugin folder as written. `${PLUGIN_ROOT}`, `${PLUGIN_DATA}`, and `${inputs.KEY}` are left
 * unexpanded; a later step expands them.
 */
export interface PluginDefinition {
  readonly root: string;
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  readonly format: "agent-plugins" | "claude";
  readonly executionTier: FidePluginExecutionTier;
  readonly skills: readonly PluginSkill[];
  readonly mcpServers: readonly PluginMcpServer[];
  /** Tools Fide exposes per server; a server without an entry exposes all of its tools. */
  readonly toolPicks: Readonly<Record<string, readonly string[]>>;
  readonly inputs: Readonly<Record<string, InputSpec>>;
  /** Extra environment from `extensions["work.fide"].mcpServers.<name>.env`, per server. */
  readonly serverEnv: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Extra HTTP headers from `extensions["work.fide"].mcpServers.<name>.headers`, per server. */
  readonly serverHeaders: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** URL overrides from `extensions["work.fide"].mcpServers.<name>.url`, per remote server; they replace the `mcp.json` URL. */
  readonly serverUrls: Readonly<Record<string, string>>;
  /** Optional OAuth overrides from `extensions["work.fide"]` or Claude `.mcp.json` `oauth`, per server. */
  readonly serverAuth: Readonly<Record<string, PluginServerAuth>>;
  /** Hooks from `extensions["work.fide"].hooks`, as written, for servers this plugin declares. */
  readonly connections?: readonly FidePluginConnectionDependency[];
  readonly views?: readonly FidePluginView[];
  readonly hooks: readonly FidePluginHook[];
  readonly skipped: readonly FidePluginSkippedItem[];
  readonly warnings: readonly string[];
}

/**
 * Problems with hooks whose tool a connected server does not offer. A server absent from
 * `serverTools` is not connected, so its hooks cannot be checked and are not reported.
 */
export const hookToolProblems = (
  hooks: readonly FidePluginHook[],
  serverTools: ReadonlyMap<string, ReadonlySet<string>>,
): readonly string[] =>
  hooks.flatMap((hook) => {
    const offered = serverTools.get(hook.server);
    if (offered === undefined || offered.has(hook.tool)) return [];
    return [
      `${hook.event} hook calls tool "${hook.tool}", but server "${hook.server}" offers ${
        offered.size === 0 ? "no tools" : [...offered].toSorted().join(", ")
      }; fix the tool name`,
    ];
  });

const decodeJsonText = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const show = (value: unknown) => JSON.stringify(value);

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const readPluginFolder = Effect.fn("PluginManifest.readPluginFolder")(function* (
  root: string,
): Effect.fn.Return<PluginDefinition, PluginManifestError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const at = (...segments: string[]) => path.join(root, ...segments);
  const fail = (file: string, problem: string) =>
    Effect.fail(new PluginManifestError({ file, problem }));

  const exists = (file: string) =>
    fs
      .exists(file)
      .pipe(
        Effect.catch((cause) =>
          fail(file, `cannot be inspected (${cause.message}); check the folder's permissions`),
        ),
      );

  const readText = (file: string) =>
    fs
      .readFileString(file)
      .pipe(
        Effect.catch((cause) =>
          fail(file, `cannot be read (${cause.message}); check that it is a readable file`),
        ),
      );

  const readJson = (file: string) =>
    readText(file).pipe(
      Effect.flatMap((text) =>
        decodeJsonText(text).pipe(
          Effect.mapError(
            (cause) =>
              new PluginManifestError({
                file,
                problem: `is not valid JSON (${cause.message}); fix the syntax`,
              }),
          ),
        ),
      ),
    );

  const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    file: string,
    value: unknown,
    excess: "ignore" | "error",
    hint: string,
  ) =>
    Schema.decodeUnknownEffect(schema)(value, {
      errors: "all",
      onExcessProperty: excess,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new PluginManifestError({
            file,
            problem: `${cause.message}\nFix it to match ${hint}.`,
          }),
      ),
    );

  const warnings: string[] = [];
  const skipped: FidePluginSkippedItem[] = [];

  const agentPluginsFile = at("plugin.json");
  const claudeFile = at(".claude-plugin", "plugin.json");
  const hasAgentPlugins = yield* exists(agentPluginsFile);
  const hasClaude = hasAgentPlugins ? false : yield* exists(claudeFile);
  if (!hasAgentPlugins && !hasClaude) {
    return yield* fail(
      root,
      "is not a plugin folder: it has neither plugin.json nor .claude-plugin/plugin.json. Add a plugin.json with $schema and name.",
    );
  }
  const format = hasAgentPlugins ? "agent-plugins" : "claude";

  const manifestFile = hasAgentPlugins ? agentPluginsFile : claudeFile;
  const rawManifest = yield* readJson(manifestFile);
  if (!isObject(rawManifest)) {
    return yield* fail(manifestFile, "must contain a JSON object; wrap its fields in { }");
  }

  if (hasAgentPlugins) {
    if (rawManifest.$schema !== pluginSchemaUrl) {
      return yield* fail(
        manifestFile,
        `$schema must be exactly "${pluginSchemaUrl}" but is ${show(rawManifest.$schema)}; set it to that URL`,
      );
    }
    for (const key of Object.keys(rawManifest)) {
      if (!knownPluginFields.has(key)) {
        warnings.push(`plugin.json: ignored unknown field "${key}"`);
      }
    }
  }

  const manifest = hasAgentPlugins
    ? yield* decode(
        AgentPluginsManifest,
        manifestFile,
        rawManifest,
        "ignore",
        "the Agent Plugins 1.0.0 plugin.json schema (name: 1-64 lowercase letters, digits, '.' or '-', starting and ending with a letter or digit)",
      )
    : yield* decode(
        ClaudeManifest,
        manifestFile,
        rawManifest,
        "ignore",
        "a Claude Code plugin manifest (name, version, description, userConfig)",
      );

  let inputs: Record<string, InputSpec> = {};
  let fideExtension: typeof FideExtension.Type = {};
  if (hasAgentPlugins) {
    const extension = (manifest as typeof AgentPluginsManifest.Type).extensions?.[fideExtensionKey];
    if (extension !== undefined) {
      fideExtension = yield* decode(
        FideExtension,
        manifestFile,
        extension,
        "ignore",
        `the "${fideExtensionKey}" extension shape (inputs, mcpServers.<name>.env, .headers, .url, .tools, .auth)`,
      );
    }
    inputs = { ...fideExtension.inputs };
  } else {
    inputs = { ...(manifest as typeof ClaudeManifest.Type).userConfig };
  }
  const inputsSource = hasAgentPlugins ? `extensions["${fideExtensionKey}"].inputs` : "userConfig";
  for (const [key, spec] of Object.entries(inputs)) {
    if (!inputKeyFormat.test(key)) {
      return yield* fail(
        manifestFile,
        `${inputsSource} key "${key}" is not an identifier; rename it to letters, digits, and underscores, not starting with a digit`,
      );
    }
    if (spec.sensitive === true && spec.type !== "string") {
      return yield* fail(
        manifestFile,
        `${inputsSource}.${key} is sensitive but type is "${spec.type}"; only string inputs can be sensitive`,
      );
    }
    if (spec.default !== undefined && typeof spec.default !== spec.type) {
      return yield* fail(
        manifestFile,
        `${inputsSource}.${key}.default is a ${typeof spec.default} but type is "${spec.type}"; make them agree`,
      );
    }
    if (spec.options !== undefined) {
      if (spec.type !== "string") {
        return yield* fail(
          manifestFile,
          `${inputsSource}.${key}.options is only allowed on string inputs, not "${spec.type}"`,
        );
      }
      if (spec.sensitive === true) {
        return yield* fail(
          manifestFile,
          `${inputsSource}.${key} cannot be both sensitive and use options; remove sensitive or options`,
        );
      }
      if (spec.options.length === 0) {
        return yield* fail(
          manifestFile,
          `${inputsSource}.${key}.options must list at least one option`,
        );
      }
      const seenValues = new Set<string>();
      for (const option of spec.options) {
        if (option.value.trim() === "" || option.label.trim() === "") {
          return yield* fail(
            manifestFile,
            `${inputsSource}.${key}.options entries must have non-empty value and label`,
          );
        }
        if (seenValues.has(option.value)) {
          return yield* fail(
            manifestFile,
            `${inputsSource}.${key}.options has duplicate value "${option.value}"; make each option value unique`,
          );
        }
        seenValues.add(option.value);
      }
      if (spec.default !== undefined && !seenValues.has(String(spec.default))) {
        return yield* fail(
          manifestFile,
          `${inputsSource}.${key}.default ${show(spec.default)} is not one of its options (${[...seenValues].map(show).join(", ")})`,
        );
      }
    }
  }
  for (const [key, spec] of Object.entries(inputs)) {
    if (spec.when === undefined) continue;
    const entries = Object.entries(spec.when);
    if (entries.length === 0) {
      return yield* fail(
        manifestFile,
        `${inputsSource}.${key}.when must name at least one controlling input`,
      );
    }
    for (const [depKey, expected] of entries) {
      if (depKey === key) {
        return yield* fail(manifestFile, `${inputsSource}.${key}.when cannot reference itself`);
      }
      const depSpec = inputs[depKey];
      if (depSpec === undefined) {
        return yield* fail(
          manifestFile,
          `${inputsSource}.${key}.when references unknown input "${depKey}"; declare "${depKey}" or fix the key`,
        );
      }
      if (depSpec.sensitive === true) {
        return yield* fail(
          manifestFile,
          `${inputsSource}.${key}.when cannot depend on sensitive input "${depKey}"`,
        );
      }
      const values = Array.isArray(expected) ? expected : [expected];
      if (values.length === 0) {
        return yield* fail(
          manifestFile,
          `${inputsSource}.${key}.when.${depKey} must list at least one value`,
        );
      }
      for (const value of values) {
        if (typeof value !== depSpec.type) {
          return yield* fail(
            manifestFile,
            `${inputsSource}.${key}.when.${depKey} expects ${depSpec.type} values, not ${typeof value}`,
          );
        }
        if (
          depSpec.options !== undefined &&
          !depSpec.options.some((option) => option.value === value)
        ) {
          return yield* fail(
            manifestFile,
            `${inputsSource}.${key}.when.${depKey} value ${show(value)} is not one of "${depKey}" options`,
          );
        }
      }
    }
  }
  // Reject cycles in `when` dependencies so condition evaluation is always acyclic.
  const visitState = new Map<string, "visiting" | "visited">();
  const findWhenCycle = (key: string, trail: string[]): string[] | undefined => {
    const state = visitState.get(key);
    if (state === "visited") return undefined;
    if (state === "visiting") return [...trail.slice(trail.indexOf(key)), key];
    visitState.set(key, "visiting");
    const nextTrail = [...trail, key];
    for (const depKey of Object.keys(inputs[key]?.when ?? {})) {
      const cycle = findWhenCycle(depKey, nextTrail);
      if (cycle !== undefined) return cycle;
    }
    visitState.set(key, "visited");
    return undefined;
  };
  for (const key of Object.keys(inputs)) {
    const cycle = findWhenCycle(key, []);
    if (cycle !== undefined) {
      return yield* fail(
        manifestFile,
        `${inputsSource}.${key}.when creates a cycle (${cycle.join(" -> ")}); break the cycle`,
      );
    }
  }

  // MCP servers
  const isAllowedRemoteUrl = (value: string) => {
    if (value.includes("#")) return false;
    const parsed = URL.canParse(value) ? new URL(value) : undefined;
    if (parsed === undefined) return false;
    if (parsed.username !== "" || parsed.password !== "" || parsed.hash !== "") return false;
    const loopback =
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      /^127(?:\.\d{1,3}){3}$/.test(parsed.hostname);
    return parsed.protocol === "https:" || (parsed.protocol === "http:" && loopback);
  };
  const normalizeScopes = (
    raw: string | readonly string[] | undefined,
  ): readonly string[] | undefined => {
    if (raw === undefined) return undefined;
    const list =
      typeof raw === "string"
        ? raw
            .trim()
            .split(/\s+/)
            .filter((part) => part !== "")
        : raw.map((part) => part.trim()).filter((part) => part !== "");
    return list.length > 0 ? list : undefined;
  };
  const mcpFile = at(hasAgentPlugins ? "mcp.json" : ".mcp.json");
  const mcpServers: PluginMcpServer[] = [];
  const serverAuth: Record<string, PluginServerAuth> = {};
  let mcpDocumentFailed = false;
  const skippedServerNames = new Set<string>();
  if (yield* exists(mcpFile)) {
    const mcpLabel = path.basename(mcpFile);
    const rawMcpResult = yield* Effect.result(readJson(mcpFile));
    let rawServers: JsonObject | undefined;
    if (rawMcpResult._tag === "Failure") {
      warnings.push(`${mcpLabel}: ${rawMcpResult.failure.problem}`);
      mcpDocumentFailed = true;
    } else if (!isObject(rawMcpResult.success)) {
      warnings.push(`${mcpLabel}: must contain a JSON object; wrap its fields in { }`);
      mcpDocumentFailed = true;
    } else {
      const rawMcp = rawMcpResult.success;
      let mcpDocumentValid = true;
      if (hasAgentPlugins) {
        const declared = rawMcp.$schema;
        if (declared !== mcpSchemaUrl) {
          const version =
            typeof declared === "string"
              ? /\/schemas\/([^/]+)\/mcp\.schema\.json$/.exec(declared)?.[1]
              : undefined;
          warnings.push(
            `${mcpLabel}: ${
              version !== undefined
                ? `$schema version ${version} differs from plugin.json (1.0.0); set $schema to "${mcpSchemaUrl}"`
                : `$schema must be exactly "${mcpSchemaUrl}" but is ${show(declared)}; set it to that URL`
            }`,
          );
          mcpDocumentValid = false;
          mcpDocumentFailed = true;
        } else {
          const extraKey = Object.keys(rawMcp).find(
            (key) => key !== "$schema" && key !== "mcpServers",
          );
          if (extraKey !== undefined) {
            warnings.push(`${mcpLabel}: unexpected top-level field ${show(extraKey)}`);
            mcpDocumentValid = false;
            mcpDocumentFailed = true;
          }
        }
      }
      if (mcpDocumentValid) {
        if (!isObject(rawMcp.mcpServers)) {
          warnings.push(`${mcpLabel}: mcpServers must be a JSON object`);
          mcpDocumentFailed = true;
        } else {
          rawServers = rawMcp.mcpServers;
        }
      }
    }

    for (const [name, rawServer] of Object.entries(rawServers ?? {})) {
      const label = `${mcpLabel} mcpServers.${name}`;
      const skipServer = (warning: string) => {
        warnings.push(warning);
        skipped.push({ kind: "mcp-server", name, reason: warning });
        skippedServerNames.add(name);
      };
      if (!hasAgentPlugins) {
        const unhonored = claudeServerUnhonored(rawServer);
        if (unhonored.length > 0) {
          skipped.push({
            kind: "mcp-server",
            name,
            reason: `uses ${unhonored.join(", ")}, which Fide can't honor`,
          });
          skippedServerNames.add(name);
          continue;
        }
      }
      const decodeServer: Effect.Effect<
        typeof AgentPluginsMcpServer.Type | typeof ClaudeMcpServer.Type,
        PluginManifestError
      > = hasAgentPlugins
        ? decode(
            AgentPluginsMcpServer,
            mcpFile,
            rawServer,
            "error",
            "the Agent Plugins 1.0.0 mcp.json server schema (type stdio, streamable-http, or sse)",
          )
        : decode(
            ClaudeMcpServer,
            mcpFile,
            rawServer,
            "ignore",
            "Claude Code's .mcp.json server (stdio command/args/env, or type http/sse with url)",
          );
      const decoded = yield* Effect.result(decodeServer);
      if (decoded._tag === "Failure") {
        skipServer(`${label}: ${decoded.failure.problem}`);
        continue;
      }
      const server = decoded.success;
      const fromClaude = (value: string) =>
        hasAgentPlugins
          ? value
          : value
              .replaceAll("${CLAUDE_PLUGIN_ROOT}", "${PLUGIN_ROOT}")
              .replaceAll("${CLAUDE_PLUGIN_DATA}", "${PLUGIN_DATA}")
              .replaceAll(/\$\{user_config\.([^}]*)\}/g, "${inputs.$1}");
      const mapValues = (record: Readonly<Record<string, string>> | undefined) =>
        Object.fromEntries(Object.entries(record ?? {}).map(([k, v]) => [k, fromClaude(v)]));

      if ("command" in server) {
        const command = fromClaude(server.command);
        const isRelative = command.startsWith("./");
        if (
          /[\r\n\0]/.test(command) ||
          (!isRelative && (/\s/.test(command) || command.includes("/") || command.includes("\\")))
        ) {
          skipServer(
            `${label}.command "${server.command}" must be a single token: a bare executable name or a ./-relative path. Move arguments into "args".`,
          );
          continue;
        }
        if (isRelative && leavesFolder(command)) {
          skipServer(
            `${label}.command "${server.command}" leads outside the plugin folder; point it at a file inside it`,
          );
          continue;
        }
        const reservedEnv = Object.keys(server.env ?? {}).find(
          (key) => key === "PLUGIN_ROOT" || key === "PLUGIN_DATA",
        );
        if (reservedEnv !== undefined) {
          skipServer(
            `${label}.env must not set ${reservedEnv}; Fide provides it. Remove that entry.`,
          );
          continue;
        }
        const cwd = server.cwd === undefined ? undefined : fromClaude(server.cwd);
        if (
          cwd !== undefined &&
          !/^(?:\.\/|\$\{PLUGIN_ROOT\}(?:\/|$)|\$\{PLUGIN_DATA\}(?:\/|$))/.test(cwd)
        ) {
          skipServer(
            `${label}.cwd "${server.cwd}" must start with ./, \${PLUGIN_ROOT}, or \${PLUGIN_DATA}; make it plugin-relative`,
          );
          continue;
        }
        if (cwd !== undefined && leavesFolder(cwd.replace(/^\$\{PLUGIN_(?:ROOT|DATA)\}/, "."))) {
          skipServer(
            `${label}.cwd "${server.cwd}" leads outside its folder; keep it inside \${PLUGIN_ROOT} or \${PLUGIN_DATA}`,
          );
          continue;
        }
        const args = (server.args ?? []).map(fromClaude);
        const env = mapValues(server.env);
        if (hasAgentPlugins) {
          const withInput = [...args, ...Object.values(env)].find((value) =>
            /\$\{inputs\./.test(value),
          );
          if (withInput !== undefined) {
            skipServer(
              `${label} uses ${show(withInput)}, but mcp.json can't reference inputs; move it to extensions["${fideExtensionKey}"].mcpServers.${name}.env in plugin.json`,
            );
            continue;
          }
        }
        mcpServers.push({
          name,
          transport: "stdio",
          command,
          args,
          env,
          ...(cwd === undefined ? {} : { cwd }),
        });
      } else {
        const url = fromClaude(server.url);
        const headers = mapValues(server.headers);
        if (hasAgentPlugins) {
          const withInput = [url, ...Object.values(headers)].find((value) =>
            /\$\{inputs\./.test(value),
          );
          if (withInput !== undefined) {
            const target = withInput === url ? "url" : "headers";
            skipServer(
              `${label} uses ${show(withInput)}, but mcp.json can't reference inputs; ${
                target === "url"
                  ? "keep a plain default URL here and set the input-based one in"
                  : "move it to"
              } extensions["${fideExtensionKey}"].mcpServers.${name}.${target} in plugin.json`,
            );
            continue;
          }
        }
        if (!isAllowedRemoteUrl(url)) {
          skipServer(
            `${label}.url "${server.url}" must be an absolute https URL (http only for localhost, with no userinfo or fragment); fix the URL`,
          );
          continue;
        }
        const headerProblem = validateHeaders(headers, label);
        if (headerProblem !== undefined) {
          skipServer(headerProblem);
          continue;
        }
        if ("oauth" in server && server.oauth !== undefined) {
          const clientId =
            server.oauth.clientId === undefined ? undefined : fromClaude(server.oauth.clientId);
          const clientSecret =
            server.oauth.clientSecret === undefined
              ? undefined
              : fromClaude(server.oauth.clientSecret);
          const authServerMetadataUrl =
            server.oauth.authServerMetadataUrl === undefined
              ? undefined
              : fromClaude(server.oauth.authServerMetadataUrl);
          const scopes = normalizeScopes(server.oauth.scopes);
          const placeholder = /\$\{PLUGIN_(?:ROOT|DATA)\}/;
          if (
            [clientId, clientSecret, authServerMetadataUrl].some(
              (value) => value !== undefined && placeholder.test(value),
            )
          ) {
            skipServer(
              `${label}.oauth uses \${PLUGIN_ROOT} or \${PLUGIN_DATA}, which only expand in stdio args, env, and cwd; remove it`,
            );
            continue;
          }
          if (
            authServerMetadataUrl !== undefined &&
            !/\$\{inputs\./.test(authServerMetadataUrl) &&
            !isAllowedRemoteUrl(authServerMetadataUrl)
          ) {
            skipServer(
              `${label}.oauth.authServerMetadataUrl "${server.oauth.authServerMetadataUrl}" must be an absolute https URL (http only for localhost, with no userinfo or fragment); fix the URL`,
            );
            continue;
          }
          serverAuth[name] = {
            ...(clientId === undefined ? {} : { clientId }),
            ...(clientSecret === undefined ? {} : { clientSecret }),
            ...(scopes === undefined ? {} : { scopes }),
            ...(authServerMetadataUrl === undefined ? {} : { authServerMetadataUrl }),
          };
        }
        mcpServers.push({
          name,
          transport: server.type === "sse" ? "sse" : "streamable-http",
          url,
          headers,
        });
      }
    }
  }

  // Fide extension: servers, tools, env, headers, auth
  const serversByName = new Map(mcpServers.map((server) => [server.name, server] as const));
  const toolPicks: Record<string, readonly string[]> = {};
  const serverEnv: Record<string, Record<string, string>> = {};
  const serverHeaders: Record<string, Record<string, string>> = {};
  const serverUrls: Record<string, string> = {};
  for (const [name, config] of Object.entries(fideExtension.mcpServers ?? {})) {
    const declaredServer = serversByName.get(name);
    if (declaredServer === undefined) {
      if (mcpDocumentFailed || skippedServerNames.has(name)) continue;
      return yield* fail(
        manifestFile,
        `extensions["${fideExtensionKey}"].mcpServers.${name} names no server in mcp.json (${
          serversByName.size === 0
            ? "it has none"
            : `it has ${[...serversByName.keys()].join(", ")}`
        }); rename it to a server defined in mcp.json or remove it`,
      );
    }
    if (config.tools !== undefined) toolPicks[name] = config.tools;
    if (config.env !== undefined) serverEnv[name] = { ...config.env };
    if (config.headers !== undefined) serverHeaders[name] = { ...config.headers };
    if (config.url !== undefined) {
      if (declaredServer.transport === "stdio") {
        return yield* fail(
          manifestFile,
          `extensions["${fideExtensionKey}"].mcpServers.${name}.url applies only to remote MCP servers, not stdio`,
        );
      }
      serverUrls[name] = config.url;
    }
    if (config.auth !== undefined) {
      if (declaredServer.transport === "stdio") {
        return yield* fail(
          manifestFile,
          `extensions["${fideExtensionKey}"].mcpServers.${name}.auth applies only to remote MCP servers, not stdio`,
        );
      }
      const scopes = normalizeScopes(config.auth.scopes);
      serverAuth[name] = {
        ...(config.auth.clientId === undefined ? {} : { clientId: config.auth.clientId }),
        ...(config.auth.clientSecret === undefined
          ? {}
          : { clientSecret: config.auth.clientSecret }),
        ...(scopes === undefined ? {} : { scopes }),
        ...(config.auth.authServerMetadataUrl === undefined
          ? {}
          : { authServerMetadataUrl: config.auth.authServerMetadataUrl }),
      };
    }
  }

  const connections: FidePluginConnectionDependency[] = [];
  const connectionsById = new Map<string, FidePluginConnectionDependency>();
  for (const [index, raw] of (fideExtension.connections ?? []).entries()) {
    const where = `extensions["work.fide"].connections[${index}]`;
    const dep = yield* decode(FidePluginConnectionDependency, manifestFile, raw, "error", where);
    if (connectionsById.has(dep.id)) {
      return yield* fail(manifestFile, `${where} repeats connection dependency id "${dep.id}"`);
    }
    if (serversByName.has(dep.id)) {
      return yield* fail(
        manifestFile,
        `${where} uses id "${dep.id}", which conflicts with an MCP server declared in ${path.basename(mcpFile)}`,
      );
    }
    if (dep.tools.length === 0) {
      return yield* fail(manifestFile, `${where}.tools must declare at least one tool`);
    }
    const depToolNames = new Set<string>();
    for (const tool of dep.tools) {
      if (depToolNames.has(tool.name)) {
        return yield* fail(manifestFile, `${where}.tools repeats tool name "${tool.name}"`);
      }
      depToolNames.add(tool.name);
    }
    connectionsById.set(dep.id, dep);
    connections.push(dep);
  }

  const views: FidePluginView[] = [];
  for (const [index, raw] of (fideExtension.views ?? []).entries()) {
    const where = `extensions["work.fide"].views[${index}]`;
    const view = yield* decode(FidePluginView, manifestFile, raw, "error", where);
    if (views.some((other) => other.id === view.id))
      return yield* fail(manifestFile, `${where} repeats view id "${view.id}"`);
    if (view.csp) {
      const checked = readMcpAppCsp(view.csp);
      for (const field of ["connectDomains", "resourceDomains"] as const) {
        const domains = view.csp[field];
        if (
          domains &&
          (domains.length !== checked?.[field]?.length ||
            domains.some((domain) => !domain.startsWith("https://")))
        ) {
          return yield* fail(
            manifestFile,
            `${where}.csp.${field} requires 1–32 HTTPS origins without paths`,
          );
        }
      }
    }
    if ("server" in view.source) {
      if (!serversByName.has(view.source.server))
        return yield* fail(
          manifestFile,
          `${where} names an unknown MCP resource server "${view.source.server}"`,
        );
    } else if (!(yield* exists(at(view.source.entry)))) {
      return yield* fail(
        manifestFile,
        `${where} is missing ${view.source.entry}. Build the view before installing.`,
      );
    }
    const names = new Set<string>();
    for (const tool of view.tools ?? []) {
      if (names.has(tool.name))
        return yield* fail(manifestFile, `${where} repeats tool name "${tool.name}"`);
      const externalDep =
        tool.plugin === undefined ? connectionsById.get(tool.connection) : undefined;
      if (externalDep) {
        if (!externalDep.tools.some((declared) => declared.name === tool.name)) {
          return yield* fail(
            manifestFile,
            `${where} requests tool "${tool.name}" on external connection "${tool.connection}", but that tool is not declared in extensions["work.fide"].connections`,
          );
        }
      } else if (
        (tool.plugin === undefined || tool.plugin === manifest.name) &&
        !serversByName.has(tool.connection)
      )
        return yield* fail(
          manifestFile,
          `${where} names an unknown MCP server "${tool.connection}". Specify its owning plugin, declare it in mcp.json, or declare it under extensions["work.fide"].connections.`,
        );
      names.add(tool.name);
    }
    if (view.openingTool && !names.has(view.openingTool.name))
      return yield* fail(manifestFile, `${where}.openingTool must name a requested tool`);
    views.push(view);
  }
  const hooks: FidePluginHook[] = [];
  const hooksSource = `extensions["${fideExtensionKey}"].hooks`;
  for (const [index, raw] of (fideExtension.hooks ?? []).entries()) {
    const where = `${hooksSource}[${index}]`;
    if (!isObject(raw)) {
      return yield* fail(
        manifestFile,
        `${where} must be an object with event, server, tool, input`,
      );
    }
    if (!(FIDE_PLUGIN_HOOK_EVENTS as readonly unknown[]).includes(raw.event)) {
      return yield* fail(
        manifestFile,
        `${where}.event ${show(raw.event)} is not a Fide event; use one of ${FIDE_PLUGIN_HOOK_EVENTS.join(", ")}`,
      );
    }
    const hook = yield* decode(
      FidePluginHook,
      manifestFile,
      raw,
      "error",
      `a hook (event, server, tool, input, on turn.completed statuses and includeSubagents, and on prompt.submit onFailure) at ${where}`,
    );
    if (hook.event !== "turn.completed") {
      for (const field of ["statuses", "includeSubagents"] as const) {
        if (hook[field] !== undefined) {
          return yield* fail(
            manifestFile,
            `${where}.${field} applies only to turn.completed hooks, not ${hook.event}; remove it`,
          );
        }
      }
    }
    if (hook.event !== "prompt.submit" && hook.onFailure !== undefined) {
      return yield* fail(
        manifestFile,
        `${where}.onFailure applies only to prompt.submit hooks, not ${hook.event}; remove it`,
      );
    }
    if (hook.statuses !== undefined) {
      if (hook.statuses.length === 0) {
        return yield* fail(
          manifestFile,
          `${where}.statuses must list at least one status; remove it to get ["completed"]`,
        );
      }
      if (new Set(hook.statuses).size !== hook.statuses.length) {
        return yield* fail(manifestFile, `${where}.statuses lists a status twice; list each once`);
      }
    }
    const externalHookDep = connectionsById.get(hook.server);
    if (externalHookDep) {
      if (!externalHookDep.tools.some((declared) => declared.name === hook.tool)) {
        return yield* fail(
          manifestFile,
          `${where}.tool "${hook.tool}" is not declared on external connection "${hook.server}" in extensions["work.fide"].connections`,
        );
      }
    } else if (!serversByName.has(hook.server)) {
      if (mcpDocumentFailed || skippedServerNames.has(hook.server)) {
        warnings.push(
          `${where}: skipped ${hook.event} hook because its server "${hook.server}" could not be read from ${path.basename(mcpFile)}`,
        );
        continue;
      }
      return yield* fail(
        manifestFile,
        `${where}.server "${hook.server}" names no server in ${path.basename(mcpFile)} or extensions["work.fide"].connections (${
          serversByName.size === 0
            ? "it has none"
            : `it has ${[...serversByName.keys()].join(", ")}`
        }); use a server or connection dependency the plugin declares`,
      );
    }
    const inputProblem = hookInputProblem(hook.event, hook.input);
    if (inputProblem !== undefined) {
      return yield* fail(manifestFile, `${where}.${inputProblem}`);
    }
    hooks.push(hook);
  }

  const declaredInputs = new Set(Object.keys(inputs));
  const checkInputRefs = (where: string, file: string, value: string) => {
    for (const match of value.matchAll(/\$\{inputs\.([^}]*)\}/g)) {
      if (!declaredInputs.has(match[1]!)) {
        return fail(
          file,
          `${where} uses \${inputs.${match[1]}} but no input "${match[1]}" is declared; add it to ${inputsSource} or fix the name`,
        );
      }
    }
    return Effect.void;
  };
  for (const server of mcpServers) {
    if (format === "agent-plugins") continue;
    const where = `${path.basename(mcpFile)} mcpServers.${server.name}`;
    const values =
      server.transport === "stdio"
        ? [...server.args, ...Object.values(server.env)]
        : [server.url, ...Object.values(server.headers)];
    for (const value of values) yield* checkInputRefs(where, mcpFile, value);
  }
  for (const [name, env] of Object.entries(serverEnv)) {
    for (const value of Object.values(env)) {
      yield* checkInputRefs(
        `extensions["${fideExtensionKey}"].mcpServers.${name}.env`,
        manifestFile,
        value,
      );
    }
  }
  const pluginPathPlaceholder = /\$\{PLUGIN_(?:ROOT|DATA)\}/;
  for (const [name, headers] of Object.entries(serverHeaders)) {
    const where = `extensions["${fideExtensionKey}"].mcpServers.${name}.headers`;
    for (const value of Object.values(headers)) {
      if (pluginPathPlaceholder.test(value)) {
        return yield* fail(
          manifestFile,
          `${where} uses \${PLUGIN_ROOT} or \${PLUGIN_DATA}, which only expand in stdio args, env, and cwd; remove it`,
        );
      }
      yield* checkInputRefs(where, manifestFile, value);
    }
  }
  for (const [name, url] of Object.entries(serverUrls)) {
    const where = `extensions["${fideExtensionKey}"].mcpServers.${name}.url`;
    if (pluginPathPlaceholder.test(url)) {
      return yield* fail(
        manifestFile,
        `${where} uses \${PLUGIN_ROOT} or \${PLUGIN_DATA}, which only expand in stdio args, env, and cwd; remove it`,
      );
    }
    yield* checkInputRefs(where, manifestFile, url);
    for (const [, key] of url.matchAll(/\$\{inputs\.([^}]*)\}/g)) {
      if (inputs[key!]?.sensitive === true) {
        return yield* fail(
          manifestFile,
          `${where} uses \${inputs.${key}}, which is sensitive; URLs appear in logs and errors, so use a non-sensitive input here and send secrets in headers`,
        );
      }
    }
    if (!/\$\{inputs\./.test(url) && !isAllowedRemoteUrl(url)) {
      return yield* fail(
        manifestFile,
        `${where} "${url}" must be an absolute https URL (http only for localhost); fix the URL`,
      );
    }
  }
  for (const [name, auth] of Object.entries(serverAuth)) {
    const authFile = format === "agent-plugins" ? manifestFile : mcpFile;
    const where =
      format === "agent-plugins"
        ? `extensions["${fideExtensionKey}"].mcpServers.${name}.auth`
        : `${path.basename(mcpFile)} mcpServers.${name}.oauth`;
    for (const value of [auth.clientId, auth.clientSecret, auth.authServerMetadataUrl]) {
      if (value === undefined) continue;
      if (pluginPathPlaceholder.test(value)) {
        return yield* fail(
          authFile,
          `${where} uses \${PLUGIN_ROOT} or \${PLUGIN_DATA}, which only expand in stdio args, env, and cwd; remove it`,
        );
      }
      yield* checkInputRefs(where, authFile, value);
    }
    if (
      auth.authServerMetadataUrl !== undefined &&
      !/\$\{inputs\./.test(auth.authServerMetadataUrl) &&
      !isAllowedRemoteUrl(auth.authServerMetadataUrl)
    ) {
      return yield* fail(
        authFile,
        `${where}.authServerMetadataUrl "${auth.authServerMetadataUrl}" must be an absolute https URL (http only for localhost); fix the URL`,
      );
    }
  }

  const skills: PluginSkill[] = [];
  let hasSkillScripts = false;
  const skillsDirectory = at("skills");
  if (yield* exists(skillsDirectory)) {
    const entries = yield* fs
      .readDirectory(skillsDirectory)
      .pipe(
        Effect.catch((cause) =>
          fail(skillsDirectory, `cannot be listed (${cause.message}); check that it is a folder`),
        ),
      );
    for (const entry of [...entries].toSorted()) {
      const directory = path.join(skillsDirectory, entry);
      const info = yield* fs
        .stat(directory)
        .pipe(Effect.catch((cause) => fail(directory, `cannot be inspected (${cause.message})`)));
      if (info.type !== "Directory") continue;
      const file = path.join(directory, "SKILL.md");
      if (!(yield* exists(file))) continue;
      const skillLabel = `skills/${entry}/SKILL.md`;
      const skipSkill = (reason: string) => {
        warnings.push(`${skillLabel}: ${reason}`);
        skipped.push({ kind: "skill", name: entry, reason });
      };
      const textResult = yield* Effect.result(readText(file));
      if (textResult._tag === "Failure") {
        skipSkill(textResult.failure.problem);
        continue;
      }
      const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(textResult.success)?.[1];
      if (block === undefined) {
        skipSkill(
          `has no YAML frontmatter; start the file with --- name: ${entry} / description: ... ---`,
        );
        continue;
      }
      const parsedResult = yield* Effect.result(
        Effect.try({
          try: () => parseYaml(block) as unknown,
          catch: (cause) =>
            new PluginManifestError({
              file,
              problem: `frontmatter is not valid YAML (${cause instanceof Error ? cause.message : String(cause)}); fix the syntax`,
            }),
        }),
      );
      if (parsedResult._tag === "Failure") {
        skipSkill(parsedResult.failure.problem);
        continue;
      }
      const frontmatterResult = yield* Effect.result(
        decode(
          SkillFrontmatter,
          file,
          parsedResult.success,
          "ignore",
          "skill frontmatter (name and a non-empty description)",
        ),
      );
      if (frontmatterResult._tag === "Failure") {
        skipSkill(frontmatterResult.failure.problem);
        continue;
      }
      if (frontmatterResult.success.name !== entry) {
        skipSkill(
          `frontmatter name "${frontmatterResult.success.name}" must match its folder "${entry}"; rename one so they agree`,
        );
        continue;
      }
      if (!hasSkillScripts) {
        const scriptsDir = path.join(directory, "scripts");
        if (yield* exists(scriptsDir)) {
          const scriptsInfo = yield* Effect.result(fs.stat(scriptsDir));
          if (scriptsInfo._tag === "Success" && scriptsInfo.success.type === "Directory") {
            const scriptEntries = yield* Effect.result(fs.readDirectory(scriptsDir));
            if (scriptEntries._tag === "Success" && scriptEntries.success.length > 0) {
              hasSkillScripts = true;
            }
          }
        }
      }
      skills.push({ name: entry, description: frontmatterResult.success.description, file });
    }
  }

  if (!hasAgentPlugins) {
    // Claude Code treats `commands/<name>.md` as an older form of skill, so Fide serves it as one.
    const commandsDirectory = at("commands");
    if (yield* exists(commandsDirectory)) {
      const entries = yield* fs
        .readDirectory(commandsDirectory)
        .pipe(
          Effect.catch((cause) =>
            fail(
              commandsDirectory,
              `cannot be listed (${cause.message}); check that it is a folder`,
            ),
          ),
        );
      for (const entry of [...entries].toSorted()) {
        const file = path.join(commandsDirectory, entry);
        const info = yield* fs
          .stat(file)
          .pipe(Effect.catch((cause) => fail(file, `cannot be inspected (${cause.message})`)));
        if (info.type === "Directory") {
          skipped.push({
            kind: "unsupported-component",
            name: `commands/${entry}/`,
            reason: "namespaced Claude Code commands aren't read",
          });
          continue;
        }
        if (!entry.endsWith(".md")) continue;
        const name = entry.slice(0, -".md".length);
        if (!/^[^\s/:]+$/.test(name)) {
          return yield* fail(
            file,
            `"${name}" can't be a command name; rename the file without spaces or colons`,
          );
        }
        if (skills.some((skill) => skill.name === name)) {
          return yield* fail(
            file,
            `has the same name as skills/${name}; rename one so /${manifest.name}:${name} means one thing`,
          );
        }
        const text = yield* readText(file);
        const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
        const parsed =
          block === null
            ? undefined
            : yield* Effect.try({
                try: () => parseYaml(block[1] ?? "") as unknown,
                catch: (cause) =>
                  new PluginManifestError({
                    file,
                    problem: `frontmatter is not valid YAML (${cause instanceof Error ? cause.message : String(cause)}); fix the syntax`,
                  }),
              });
        const declared =
          isObject(parsed) && typeof parsed.description === "string"
            ? parsed.description.trim()
            : "";
        // As in Claude Code, a command without a description is described by its first line.
        const body = block === null ? text : text.slice(block[0].length);
        const firstLine =
          body
            .split(/\r?\n/)
            .find((line) => line.trim() !== "")
            ?.trim() ?? "";
        const description = declared !== "" ? declared : firstLine;
        if (description === "") {
          return yield* fail(file, "is empty; write the command's instructions or remove the file");
        }
        skills.push({ name, description, file });
      }
    }

    const folders: ReadonlyArray<readonly [string, string]> = [
      ["hooks", "Claude Code hooks"],
      ["agents", "Claude Code agents"],
      ["output-styles", "Claude Code output styles"],
      ["monitors", "Claude Code monitors"],
      ["bin", "Claude Code bin executables"],
    ];
    for (const [folder, label] of folders) {
      if (yield* exists(at(folder))) {
        skipped.push({
          kind: "unsupported-component",
          name: `${folder}/`,
          reason: `${label} don't run in Fide`,
        });
      }
    }
    if (yield* exists(at(".lsp.json"))) {
      skipped.push({
        kind: "unsupported-component",
        name: ".lsp.json",
        reason: "Claude Code language servers don't run in Fide",
      });
    }
    const hooksConfig = at("hooks", "hooks.json");
    if ((yield* exists(hooksConfig)) && /"modules"\s*:/.test(yield* readText(hooksConfig))) {
      skipped.push({
        kind: "unsupported-component",
        name: "hooks/hooks.json modules",
        reason: "Claude Code mods don't run in Fide",
      });
    }
    const manifestFields: ReadonlyArray<readonly [string, string]> = [
      ["hooks", "Claude Code hooks"],
      ["agents", "Claude Code agents"],
      ["commands", "Claude Code commands"],
      ["outputStyles", "Claude Code output styles"],
      ["monitors", "Claude Code monitors"],
      ["lspServers", "Claude Code language servers"],
    ];
    for (const [field, label] of manifestFields) {
      if (field in rawManifest) {
        skipped.push({
          kind: "unsupported-component",
          name: `${field} in .claude-plugin/plugin.json`,
          reason: `${label} don't run in Fide`,
        });
      }
    }
    if ("mcpServers" in rawManifest) {
      warnings.push(
        ".claude-plugin/plugin.json: ignored mcpServers; Fide reads MCP servers from .mcp.json only",
      );
    }
  }

  const generatedDirs = [
    "node_modules",
    ".vite",
    ".turbo",
    ".next",
    ".cache",
    "__pycache__",
    ".venv",
    "venv",
  ];
  const presentGeneratedDirs: string[] = [];
  for (const dir of generatedDirs) {
    const info = yield* fs.stat(at(dir)).pipe(Effect.option);
    if (info._tag === "Some" && info.value.type === "Directory") {
      presentGeneratedDirs.push(dir);
    }
  }
  if (presentGeneratedDirs.length > 0) {
    warnings.push(
      `Plugin folder contains generated directories (${presentGeneratedDirs.join(", ")}) that are usually gitignored and left out of published plugins.`,
    );
  }

  const executionTier: FidePluginExecutionTier =
    hasSkillScripts || mcpServers.some((server) => server.transport === "stdio")
      ? "local-code"
      : "no-local-code";

  return {
    root,
    name: manifest.name,
    ...(manifest.version === undefined ? {} : { version: manifest.version }),
    ...(manifest.description === undefined ? {} : { description: manifest.description }),
    format,
    executionTier,
    skills,
    mcpServers,
    toolPicks,
    inputs,
    serverEnv,
    serverHeaders,
    serverUrls,
    serverAuth,
    ...(connections.length ? { connections } : {}),
    ...(views.length ? { views } : {}),
    hooks,
    skipped,
    warnings,
  } satisfies PluginDefinition;
});
