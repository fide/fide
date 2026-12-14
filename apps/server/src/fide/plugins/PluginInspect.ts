// @effect-diagnostics nodeBuiltinImport:off -- Sandboxed file access for plugins, skills, and MCP server scripts.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import {
  FidePluginError,
  type FidePluginInspectFileEntry,
  type FidePluginMcpTool,
  type FidePluginsCallToolInput,
  type FidePluginsCallToolResult,
  type FidePluginsCreateSkillInput,
  type FidePluginsCreateSkillResult,
  type FidePluginsDeleteSkillInput,
  type FidePluginsWriteSkillFileInput,
  type FidePluginsWriteSkillFileResult,
  type FidePluginsInspectMcpServerResult,
  type FidePluginsCallNativeMcpToolInput,
  type FidePluginsInspectNativeMcpInput,
  type FidePluginsListFilesResult,
  type FidePluginsReadFileInput,
  type FidePluginsReadFileResult,
  type McpServerTransport,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpClient, McpProtocol } from "effect/ai";
import { HttpClient } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import packageJson from "../../../package.json" with { type: "json" };
import type * as McpClientOAuth from "../../mcp/McpClientOAuth.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import type { PluginRecord } from "./PluginRecord.ts";
import { inheritedEnv, isAppOnlyTool, toInteractiveToolResult } from "./PluginTools.ts";

import { redactSecrets } from "./PluginToolMiddleware.ts";
import { nativeMcpSecrets, resolveNativeMcp, type NativeMcpOptions } from "./NativeMcpConfigs.ts";

const MAX_READ_BYTES = 128 * 1024;
const MAX_LIST_FILES = 200;
const MAX_WALK_DEPTH = 6;
const INSPECT_TIMEOUT = Duration.seconds(15);
const PROTOCOL = McpProtocol.v2025_11_25;

const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "__pycache__",
  ".venv",
  "venv",
]);

const SENSITIVE_NAME_RE =
  /^\.env($|\.)|^\.npmrc$|^\.netrc$|^\.vault-key$|^\.t3-token$|^\.bot-mcp-token$|^id_(rsa|ed25519|ecdsa)|\.(pem|key|p12|pfx|keystore)$/i;

const SCRIPT_EXT_RE =
  /\.(mjs|cjs|js|ts|mts|cts|jsx|tsx|py|sh|bash|zsh|rb|lua|json|yaml|yml|toml)$/i;

const isSensitiveFileName = (name: string) => SENSITIVE_NAME_RE.test(name);

const within = (base: string, target: string) =>
  target === base || target.startsWith(`${base}${NodePath.sep}`);

const toPosixPath = (relative: string) => relative.split(NodePath.sep).join("/");

const failInspect = (message: string) => Effect.fail(new FidePluginError({ message }));

const safeRealpath = (filePath: string) =>
  Effect.tryPromise({
    try: () => NodeFSP.realpath(filePath),
    catch: () => new FidePluginError({ message: `Path could not be resolved: ${filePath}` }),
  });

/**
 * Readable files under `rootReal`, and whether the folder holds anything the list leaves out
 * (skipped or sensitive names, entries past the caps, unreadable entries, links leaving the root).
 */
const listReadableFiles = (
  rootReal: string,
): Effect.Effect<
  { readonly files: Array<FidePluginInspectFileEntry>; readonly unlisted: boolean },
  FidePluginError
> =>
  Effect.tryPromise({
    try: async () => {
      const files: Array<FidePluginInspectFileEntry> = [];
      const visitedDirs = new Set<string>([rootReal]);
      let unlisted = false;

      const walk = async (dir: string, depth: number): Promise<void> => {
        let entries: NodeFS.Dirent[];
        try {
          entries = await NodeFSP.readdir(dir, { withFileTypes: true });
        } catch {
          unlisted = true;
          return;
        }
        if (depth > MAX_WALK_DEPTH || files.length >= MAX_LIST_FILES) {
          if (entries.length > 0) unlisted = true;
          return;
        }
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries) {
          if (files.length >= MAX_LIST_FILES) {
            unlisted = true;
            return;
          }
          if (
            (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) ||
            isSensitiveFileName(entry.name)
          ) {
            unlisted = true;
            continue;
          }
          const full = NodePath.join(dir, entry.name);
          let resolved: string;
          let stat: NodeFS.Stats;
          try {
            resolved = await NodeFSP.realpath(full);
            stat = await NodeFSP.stat(resolved);
          } catch {
            unlisted = true;
            continue;
          }
          if (!within(rootReal, resolved)) {
            unlisted = true;
            continue;
          }
          if (stat.isDirectory()) {
            if (visitedDirs.has(resolved)) continue;
            visitedDirs.add(resolved);
            await walk(resolved, depth + 1);
          } else if (stat.isFile()) {
            files.push({
              path: toPosixPath(NodePath.relative(rootReal, resolved)),
              size: stat.size,
            });
          } else {
            unlisted = true;
          }
        }
      };

      await walk(rootReal, 0);
      return { files, unlisted };
    },
    catch: () => new FidePluginError({ message: "Could not list files for inspection." }),
  });

const readUtf8Bounded = (fileReal: string, displayPath: string, limit = MAX_READ_BYTES) =>
  Effect.tryPromise({
    try: async () => {
      const stat = await NodeFSP.stat(fileReal);
      if (!stat.isFile()) {
        throw new Error("Target is not a regular file.");
      }
      const bytesToRead = Math.min(stat.size, limit);
      const handle = await NodeFSP.open(fileReal, "r");
      let buffer: Buffer;
      try {
        buffer = Buffer.alloc(bytesToRead);
        if (bytesToRead > 0) {
          await handle.read(buffer, 0, bytesToRead, 0);
        }
      } finally {
        await handle.close();
      }
      const probeLength = Math.min(buffer.length, 8192);
      for (let index = 0; index < probeLength; index += 1) {
        if (buffer[index] === 0) {
          throw new Error("Binary files cannot be inspected as text.");
        }
      }
      return {
        path: displayPath,
        content: buffer.toString("utf8"),
        size: stat.size,
        truncated: stat.size > limit,
      };
    },
    catch: (cause) =>
      new FidePluginError({
        message: cause instanceof Error ? cause.message : "Could not read file.",
      }),
  });

const resolveInsideRoot = Effect.fn("PluginInspect.resolveInsideRoot")(function* (
  rootReal: string,
  relativePath: string,
) {
  const cleaned = relativePath.trim();
  if (!cleaned || NodePath.isAbsolute(cleaned) || cleaned.includes("\0")) {
    return yield* failInspect("Relative file path must stay inside the inspected folder.");
  }
  const segments = cleaned.split(/[\\/]+/);
  if (segments.some((segment) => segment === "..")) {
    return yield* failInspect("Relative file path cannot traverse above the inspected folder.");
  }
  if (segments.some((segment) => isSensitiveFileName(segment))) {
    return yield* failInspect("Sensitive credential files cannot be read here.");
  }
  const candidate = NodePath.resolve(rootReal, cleaned);
  const resolved = yield* safeRealpath(candidate);
  if (!within(rootReal, resolved)) {
    return yield* failInspect("File leads outside the inspected folder.");
  }
  return { resolved, displayPath: toPosixPath(NodePath.relative(rootReal, resolved)) };
});

export const readViewHtml = Effect.fn("PluginInspect.readViewHtml")(function* (
  root: string,
  entry: string,
  limit: number,
) {
  const folder = yield* safeRealpath(root);
  const { resolved, displayPath } = yield* resolveInsideRoot(folder, entry);
  if (displayPath !== entry || !entry.startsWith("views/"))
    return yield* failInspect("View entries must be regular files inside views/ without symlinks.");
  const file = yield* readUtf8Bounded(resolved, displayPath, limit);
  if (file.truncated) return yield* failInspect("View exceeds the 2 MiB limit.");
  return file.content;
});

/** Lists readable files inside an installed plugin's root directory. */
export const listPluginFiles = Effect.fn("PluginInspect.listPluginFiles")(function* (options: {
  readonly record: PluginRecord["Service"];
  readonly name: string;
}): Effect.fn.Return<FidePluginsListFilesResult, FidePluginError> {
  const plugins = yield* options.record
    .list()
    .pipe(Effect.mapError((error) => new FidePluginError({ message: error.message })));
  const plugin = plugins.find((entry) => entry.name === options.name);
  if (plugin === undefined) {
    return yield* failInspect(`Plugin "${options.name}" is not installed.`);
  }
  const rootReal = yield* safeRealpath(plugin.root);
  const { files } = yield* listReadableFiles(rootReal);
  return { root: plugin.root, files };
});

/** Detects readable local script files referenced by a stdio MCP server's command or args. */
export const discoverStdioScriptFiles = Effect.fn("PluginInspect.discoverStdioScriptFiles")(
  function* (transport: McpServerTransport) {
    if (transport.type !== "stdio") {
      return [] as ReadonlyArray<{ readonly path: string; readonly label: string }>;
    }
    const candidates = [transport.command, ...transport.args];
    const seen = new Set<string>();
    const found: Array<{ readonly path: string; readonly label: string }> = [];
    for (const token of candidates) {
      const trimmed = token.trim();
      if (!trimmed || trimmed.startsWith("-")) continue;
      const looksLikePath =
        NodePath.isAbsolute(trimmed) ||
        trimmed.startsWith("./") ||
        trimmed.startsWith("../") ||
        SCRIPT_EXT_RE.test(trimmed);
      if (!looksLikePath) continue;
      if (isSensitiveFileName(NodePath.basename(trimmed))) continue;
      const resolved = yield* Effect.promise(() =>
        NodeFSP.realpath(trimmed).then(
          async (real) => {
            const stat = await NodeFSP.stat(real);
            return stat.isFile() ? real : null;
          },
          () => null,
        ),
      );
      if (resolved === null || seen.has(resolved)) continue;
      seen.add(resolved);
      found.push({ path: resolved, label: NodePath.basename(resolved) });
    }
    return found;
  },
);

const collectKnownSkillPaths = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<string> => {
  const paths = new Set<string>();
  for (const provider of providers) {
    for (const skill of provider.skills) {
      if (skill.path) paths.add(skill.path);
    }
    for (const snapshot of provider.workspaceSnapshots ?? []) {
      for (const skill of snapshot.skills) {
        if (skill.path) paths.add(skill.path);
      }
    }
  }
  return [...paths];
};

interface SkillAccess {
  readonly record: PluginRecord["Service"];
  readonly getProviders?: Effect.Effect<ReadonlyArray<ServerProvider>> | undefined;
  readonly projectRoots?: Effect.Effect<ReadonlyArray<string>, FidePluginError> | undefined;
}

const resolveDiscoveredSkill = Effect.fn("PluginInspect.resolveDiscoveredSkill")(function* (
  options: SkillAccess,
  skillPath: string,
) {
  const providers = options.getProviders ? yield* options.getProviders : [];
  const skillReal = yield* safeRealpath(skillPath);
  const matches = yield* Effect.tryPromise({
    try: async () => {
      for (const candidate of collectKnownSkillPaths(providers)) {
        if ((await NodeFSP.realpath(candidate).catch(() => null)) === skillReal) return true;
      }
      return false;
    },
    catch: () => new FidePluginError({ message: "Could not verify discovered skill." }),
  });
  if (!matches) {
    return yield* failInspect("Skill path is not among this environment's discovered skills.");
  }
  const stat = yield* Effect.tryPromise({
    try: () => NodeFSP.stat(skillReal),
    catch: () => new FidePluginError({ message: "Skill file could not be read." }),
  });
  const skillDir = stat.isDirectory() ? skillReal : NodePath.dirname(skillReal);
  return { skillReal, skillDir, isDirectory: stat.isDirectory() };
});

const projectSkillRoots = [".agents/skills", ".claude/skills", ".codex/skills", ".opencode/skills"];
const personalSkillRoots = [...projectSkillRoots, ".config/opencode/skills"];
const reservedSkillPath = (path: string) =>
  path.split(NodePath.sep).some((segment) => segment === ".system" || segment === "node_modules");

const realpathIfPresent = (path: string): Promise<string | undefined> =>
  NodeFSP.realpath(path).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
    return undefined;
  });

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const skillFs = <A>(action: () => Promise<A>) =>
  Effect.tryPromise({
    try: action,
    catch: (error) =>
      new FidePluginError({
        message: error instanceof Error ? error.message : "Skill filesystem operation failed.",
      }),
  });

const isOutsidePlugins = Effect.fn("PluginInspect.isOutsidePlugins")(function* (
  record: PluginRecord["Service"],
  directory: string,
) {
  const plugins = yield* record
    .list()
    .pipe(Effect.mapError((error) => new FidePluginError({ message: error.message })));
  return yield* skillFs(async () => {
    const overlaps = (root: string) => within(root, directory) || within(directory, root);
    for (const plugin of plugins) {
      const root = await realpathIfPresent(plugin.root);
      if (overlaps(NodePath.resolve(plugin.root)) || (root !== undefined && overlaps(root)))
        return false;
    }
    return true;
  });
});

const isWritableSkillDir = Effect.fn("PluginInspect.isWritableSkillDir")(function* (
  options: SkillAccess,
  skillDir: string,
) {
  if (reservedSkillPath(skillDir)) return false;
  const roots = options.projectRoots ? yield* options.projectRoots : [];
  const home = NodeOS.homedir();
  const allowed = yield* skillFs(async () => {
    for (const [base, candidates] of [
      [home, personalSkillRoots],
      ...roots.map((root) => [root, projectSkillRoots] as const),
    ] as const) {
      const baseReal = await realpathIfPresent(base);
      if (baseReal === undefined) continue;
      for (const candidate of candidates) {
        const rootReal = await realpathIfPresent(NodePath.join(baseReal, candidate));
        if (
          rootReal !== undefined &&
          rootReal !== baseReal &&
          within(baseReal, rootReal) &&
          NodePath.dirname(skillDir) === rootReal
        )
          return true;
      }
    }
    return false;
  });
  return allowed && (yield* isOutsidePlugins(options.record, skillDir));
});

const requireWritableSkill = Effect.fn("PluginInspect.requireWritableSkill")(function* (
  options: SkillAccess,
  skillPath: string,
) {
  const skill = yield* resolveDiscoveredSkill(options, skillPath);
  if (!(yield* isWritableSkillDir(options, skill.skillDir))) {
    return yield* failInspect("This skill is read-only and cannot be edited here.");
  }
  return skill;
});

const MAX_WRITE_BYTES = 256 * 1024;
const quoteYamlString = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

export const writeSkillFile = Effect.fn("PluginInspect.writeSkillFile")(function* (
  options: SkillAccess & { readonly input: FidePluginsWriteSkillFileInput },
): Effect.fn.Return<FidePluginsWriteSkillFileResult, FidePluginError> {
  const { input } = options;
  const { skillDir, skillReal, isDirectory } = yield* requireWritableSkill(
    options,
    input.skillPath,
  );
  const relativePath =
    input.relativePath ?? (isDirectory ? "SKILL.md" : NodePath.basename(skillReal));
  const segments = relativePath.split(/[\\/]+/);
  if (
    NodePath.isAbsolute(relativePath) ||
    relativePath.includes("\0") ||
    segments.some((segment) => segment === ".." || isSensitiveFileName(segment))
  ) {
    return yield* failInspect("Choose a non-sensitive file path inside the skill folder.");
  }
  const size = Buffer.byteLength(input.content, "utf8");
  if (size > MAX_WRITE_BYTES) return yield* failInspect("Skill files cannot exceed 256 KB.");
  const candidate = NodePath.resolve(skillDir, relativePath);
  if (candidate === skillDir || !within(skillDir, candidate) || reservedSkillPath(candidate)) {
    return yield* failInspect("Choose a file inside the skill folder.");
  }
  yield* skillFs(async () => {
    const parent = NodePath.dirname(candidate);
    if ((await NodeFSP.realpath(parent)) !== parent) {
      throw new Error("Skill file paths cannot traverse symbolic links.");
    }
    const existing = await NodeFSP.lstat(candidate).catch((error: unknown) => {
      if (!isMissing(error)) throw error;
      return undefined;
    });
    if (existing !== undefined && !existing.isFile()) {
      throw new Error("Skill file target must be a regular file.");
    }
    const temporary = NodePath.join(parent, `.skill-write-${NodeCrypto.randomUUID()}`);
    const handle = await NodeFSP.open(temporary, "wx", existing?.mode ?? 0o600);
    try {
      try {
        await handle.writeFile(input.content, "utf8");
      } finally {
        await handle.close();
      }
      await NodeFSP.rename(temporary, candidate);
    } finally {
      await NodeFSP.rm(temporary, { force: true });
    }
  });
  return { path: toPosixPath(NodePath.relative(skillDir, candidate)), size };
});

export const createSkill = Effect.fn("PluginInspect.createSkill")(function* (
  options: SkillAccess & { readonly input: FidePluginsCreateSkillInput },
): Effect.fn.Return<FidePluginsCreateSkillResult, FidePluginError> {
  const { input } = options;
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(input.name)) {
    return yield* failInspect(
      "Use 1–64 lowercase letters, digits, or hyphens for the skill name, starting with a letter or digit.",
    );
  }
  let base: string;
  if (input.scope === "personal") {
    base = yield* safeRealpath(NodeOS.homedir());
  } else {
    const roots = options.projectRoots ? yield* options.projectRoots : [];
    const cwd = input.cwd === undefined ? undefined : NodePath.resolve(input.cwd);
    if (cwd === undefined || !roots.some((root) => NodePath.resolve(root) === cwd)) {
      return yield* failInspect("Choose a registered project workspace to create a project skill.");
    }
    base = yield* safeRealpath(cwd);
  }
  const root = NodePath.join(base, ".agents", "skills");
  const directory = NodePath.join(root, input.name);
  if (reservedSkillPath(directory) || !(yield* isOutsidePlugins(options.record, directory))) {
    return yield* failInspect("Skills cannot be created in this folder.");
  }
  const path = NodePath.join(directory, "SKILL.md");
  const description = yield* quoteYamlString(input.description).pipe(
    Effect.mapError(
      () => new FidePluginError({ message: "Could not encode the skill description." }),
    ),
  );
  const content = `---\nname: ${input.name}\ndescription: ${description}\n---\n\n${input.instructions}\n`;
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
    return yield* failInspect("Skill files cannot exceed 256 KB.");
  }
  yield* skillFs(async () => {
    for (const folder of [NodePath.dirname(root), root]) {
      await NodeFSP.mkdir(folder).catch((error: unknown) => {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      });
      if ((await NodeFSP.realpath(folder)) !== folder) {
        throw new Error("Skill roots cannot traverse symbolic links when creating a skill.");
      }
    }
    await NodeFSP.mkdir(directory).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") {
        throw new Error(`Skill "${input.name}" already exists.`);
      }
      throw error;
    });
    try {
      await NodeFSP.writeFile(path, content, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      await NodeFSP.rm(directory, { recursive: true });
      throw error;
    }
  });
  return { path, directory };
});

export const deleteSkill = Effect.fn("PluginInspect.deleteSkill")(function* (
  options: SkillAccess & { readonly input: FidePluginsDeleteSkillInput },
) {
  const { skillDir } = yield* requireWritableSkill(options, options.input.skillPath);
  yield* skillFs(() => NodeFSP.rm(skillDir, { recursive: true, force: false }));
});

/**
 * Sandboxed read-only file reader for:
 * - an installed plugin's files (`kind: "plugin"`)
 * - a discovered skill's `SKILL.md` and sibling files (`kind: "skill"`)
 * - a configured standalone stdio MCP server's local script (`kind: "mcp-script"`)
 */
export const readInspectableFile = Effect.fn("PluginInspect.readInspectableFile")(function* (
  options: SkillAccess & {
    readonly settings?: ServerSettingsService["Service"] | undefined;
    readonly input: FidePluginsReadFileInput;
  },
): Effect.fn.Return<FidePluginsReadFileResult, FidePluginError> {
  const { input } = options;
  if (input.kind === "plugin") {
    const plugins = yield* options.record
      .list()
      .pipe(Effect.mapError((error) => new FidePluginError({ message: error.message })));
    const plugin = plugins.find((entry) => entry.name === input.name);
    if (plugin === undefined) {
      return yield* failInspect(`Plugin "${input.name}" is not installed.`);
    }
    const rootReal = yield* safeRealpath(plugin.root);
    const { resolved, displayPath } = yield* resolveInsideRoot(rootReal, input.relativePath);
    const file = yield* readUtf8Bounded(resolved, displayPath);
    return { ...file, root: plugin.root };
  }

  if (input.kind === "skill") {
    const { skillReal, skillDir, isDirectory } = yield* resolveDiscoveredSkill(
      options,
      input.skillPath,
    );
    const writable = yield* isWritableSkillDir(options, skillDir);
    const { files, unlisted } = yield* listReadableFiles(skillDir);
    const folder = { files, filesUnlisted: unlisted, root: skillDir, writable };
    if (input.relativePath !== undefined) {
      const { resolved, displayPath } = yield* resolveInsideRoot(skillDir, input.relativePath);
      const read = yield* readUtf8Bounded(resolved, displayPath);
      return { ...read, ...folder };
    }
    if (isDirectory) {
      const defaultFile =
        files.find((entry) => entry.path.toLowerCase() === "skill.md") ?? files[0];
      if (defaultFile === undefined) {
        return yield* failInspect("Skill folder has no readable files.");
      }
      const { resolved, displayPath } = yield* resolveInsideRoot(skillDir, defaultFile.path);
      const read = yield* readUtf8Bounded(resolved, displayPath);
      return { ...read, ...folder };
    }
    if (isSensitiveFileName(NodePath.basename(skillReal))) {
      return yield* failInspect("Sensitive credential files cannot be read here.");
    }
    const read = yield* readUtf8Bounded(
      skillReal,
      toPosixPath(NodePath.relative(skillDir, skillReal)),
    );
    return { ...read, ...folder };
  }

  // kind === "mcp-script"
  if (options.settings === undefined) {
    return yield* failInspect("Server settings are unavailable for MCP script inspection.");
  }
  const serverSettings = yield* options.settings.getSettings.pipe(
    Effect.mapError((error) => new FidePluginError({ message: error.message })),
  );
  const effective = resolveProjectSettings(serverSettings, input.projectId ?? null).settings;
  const server = Object.hasOwn(effective.mcpServers, input.serverName)
    ? effective.mcpServers[input.serverName]
    : undefined;
  if (server === undefined) {
    return yield* failInspect(`MCP server "${input.serverName}" is not configured.`);
  }
  const scripts = yield* discoverStdioScriptFiles(server.transport);
  const targetReal = yield* safeRealpath(input.filePath);
  if (!scripts.some((script) => script.path === targetReal)) {
    return yield* failInspect(
      `File is not a configured local script of MCP server "${input.serverName}".`,
    );
  }
  return yield* readUtf8Bounded(targetReal, targetReal);
});

interface StandaloneMcpOptions {
  readonly settings?: ServerSettingsService["Service"] | undefined;
  readonly hostEnv?: NodeJS.ProcessEnv | undefined;
  readonly spawner?: Option.Option<ChildProcessSpawner["Service"]> | undefined;
  readonly httpClient?: Option.Option<HttpClient.HttpClient> | undefined;
  readonly mcpOAuth?: McpClientOAuth.McpClientOAuth["Service"] | undefined;
  readonly name: string;
  readonly cwd?: string | undefined;
  readonly native?: boolean;
  readonly projectId?: ProjectId | undefined;
}

const resolveStandaloneMcpServer = Effect.fn("PluginInspect.resolveStandaloneMcpServer")(function* (
  options: StandaloneMcpOptions,
) {
  if (options.settings === undefined) {
    return yield* failInspect("Server settings are unavailable for MCP inspection.");
  }
  const materialized = yield* options.settings.getSettings.pipe(
    Effect.mapError((error) => new FidePluginError({ message: error.message })),
  );
  const effective = resolveProjectSettings(materialized, options.projectId ?? null).settings;
  const server = Object.hasOwn(effective.mcpServers, options.name)
    ? effective.mcpServers[options.name]
    : undefined;
  if (server === undefined) {
    return yield* failInspect(`MCP server "${options.name}" is not configured.`);
  }

  return server;
});

const standaloneMcpTransport = Effect.fn("PluginInspect.standaloneMcpTransport")(function* (
  options: StandaloneMcpOptions,
  transport: McpServerTransport,
  secretValues: Array<string>,
) {
  if (transport.type === "stdio") {
    const spawner = options.spawner ? Option.getOrUndefined(options.spawner) : undefined;
    if (spawner === undefined) {
      return yield* Effect.fail("Local process spawner is unavailable on this server.");
    }
    const env: Record<string, string> = { ...inheritedEnv(options.hostEnv ?? process.env) };
    for (const entry of transport.env) {
      if (entry.value !== undefined) {
        env[entry.name] = entry.value;
        if (entry.sensitive) secretValues.push(entry.value);
      }
    }
    return yield* McpClient.stdio({
      protocol: PROTOCOL,
      command: ChildProcess.make(transport.command, [...transport.args], {
        env,
        extendEnv: false,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      }),
    }).pipe(Effect.provideService(ChildProcessSpawner, spawner));
  }
  const httpClient = options.httpClient ? Option.getOrUndefined(options.httpClient) : undefined;
  if (httpClient === undefined) {
    return yield* Effect.fail("HTTP client is unavailable on this server.");
  }
  const headers: Record<string, string> = {};
  for (const entry of transport.headers) {
    if (entry.value !== undefined) {
      headers[entry.name] = entry.value;
      if (entry.sensitive) secretValues.push(entry.value);
    }
  }
  const hasAuthHeader = Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
  if (!hasAuthHeader && options.mcpOAuth !== undefined) {
    const token = yield* options.mcpOAuth.accessToken({
      name: options.name,
      transport,
    });
    if (token !== undefined) {
      headers.Authorization = `Bearer ${token}`;
      secretValues.push(token);
    }
  }
  return yield* McpClient.http({
    protocol: PROTOCOL,
    url: transport.url,
    headers,
  }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
});

const connectStandaloneMcp = Effect.fn("PluginInspect.connectStandaloneMcp")(function* (
  options: StandaloneMcpOptions,
  transport: McpServerTransport,
  secrets: Array<string>,
) {
  const mcpTransport = yield* standaloneMcpTransport(options, transport, secrets);
  return yield* McpClient.make({ name: "Fide", version: packageJson.version }).pipe(
    Effect.provideService(McpClient.Transport, mcpTransport),
  );
});

const standaloneErrorMessage = (error: unknown, secrets: ReadonlyArray<string>, native = false) =>
  redactSecrets(error instanceof Error ? error.message : String(error), secrets, native ? 1 : 4);

const redactNativeValue = (value: unknown, secrets: readonly string[]): unknown => {
  if (typeof value === "string") return redactSecrets(value, secrets, 1);
  if (Array.isArray(value)) return value.map((item) => redactNativeValue(item, secrets));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      redactSecrets(key, secrets, 1),
      redactNativeValue(item, secrets),
    ]),
  );
};

export const callStandaloneMcpTool = Effect.fn("PluginInspect.callStandaloneMcpTool")(function* (
  options: Omit<StandaloneMcpOptions, "name"> & {
    readonly input: Extract<FidePluginsCallToolInput, { kind: "standalone" }>;
  },
): Effect.fn.Return<FidePluginsCallToolResult, FidePluginError> {
  const { input } = options;
  const connection = { ...options, name: input.serverName, projectId: input.projectId };
  const server = yield* resolveStandaloneMcpServer(connection);
  return yield* callMcpTool(connection, server.transport, input);
});

const callMcpTool = Effect.fn("PluginInspect.callMcpTool")(function* (
  connection: StandaloneMcpOptions,
  transport: McpServerTransport,
  input: Pick<FidePluginsCallNativeMcpToolInput, "toolName" | "arguments">,
) {
  const secrets = connection.native ? nativeMcpSecrets(transport) : [];
  const started = performance.now();
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const client = yield* connectStandaloneMcp(connection, transport, secrets);
      const tools = yield* client.listTools();
      const tool = tools.find((tool) => tool.name === input.toolName);
      if (tool === undefined) {
        return yield* Effect.fail(
          `Tool "${input.toolName}" is not offered by MCP server "${connection.name}".`,
        );
      }
      return yield* client.callTool({ tool, arguments: input.arguments });
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(30),
      orElse: () => Effect.fail("MCP server did not answer within 30s."),
    }),
    Effect.mapError(
      (error) =>
        new FidePluginError({ message: standaloneErrorMessage(error, secrets, connection.native) }),
    ),
  );
  const projected = toInteractiveToolResult(result, started, connection.native ? [] : secrets);
  if (!connection.native) return projected;
  return {
    ...projected,
    content: projected.content.map((item) => redactNativeValue(item, secrets)),
    ...(projected.structuredContent === undefined
      ? {}
      : {
          structuredContent: redactNativeValue(projected.structuredContent, secrets),
        }),
  };
});

export const inspectStandaloneMcpServer = Effect.fn("PluginInspect.inspectStandaloneMcpServer")(
  function* (
    options: StandaloneMcpOptions,
  ): Effect.fn.Return<FidePluginsInspectMcpServerResult, FidePluginError> {
    const server = yield* resolveStandaloneMcpServer(options);
    return yield* inspectMcpTransport(options, server.transport);
  },
);

const inspectMcpTransport = Effect.fn("PluginInspect.inspectMcpTransport")(function* (
  options: StandaloneMcpOptions,
  transport: McpServerTransport,
): Effect.fn.Return<FidePluginsInspectMcpServerResult, FidePluginError> {
  const { native } = options;
  const secretValues = native ? nativeMcpSecrets(transport) : [];
  const scriptFiles = native ? [] : [...(yield* discoverStdioScriptFiles(transport))];
  const probe = Effect.scoped(
    connectStandaloneMcp(options, transport, secretValues).pipe(
      Effect.flatMap((client) => client.listTools()),
    ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: INSPECT_TIMEOUT,
      orElse: () =>
        Effect.fail(`MCP server did not answer within ${Duration.toSeconds(INSPECT_TIMEOUT)}s.`),
    }),
  );

  return yield* probe.pipe(
    Effect.match({
      onFailure: (error) => ({
        tools: [],
        scriptFiles,
        problem: standaloneErrorMessage(error, secretValues, native),
      }),
      onSuccess: (rawTools) => ({
        tools: rawTools
          .filter((tool) => !isAppOnlyTool(tool))
          .map((tool): FidePluginMcpTool => ({
            name: native ? redactSecrets(tool.name, secretValues, 1) : tool.name,
            modelName: native ? redactSecrets(tool.name, secretValues, 1) : tool.name,
            ...(tool.description === undefined
              ? {}
              : {
                  description: native
                    ? redactSecrets(tool.description, secretValues, 1)
                    : tool.description,
                }),
            ...(tool.inputSchema === undefined
              ? {}
              : {
                  inputSchema: native
                    ? redactNativeValue(tool.inputSchema, secretValues)
                    : tool.inputSchema,
                }),
          }))
          .toSorted((left, right) => left.name.localeCompare(right.name)),
        scriptFiles,
      }),
    }),
  );
});

export const inspectNativeMcpServer = Effect.fn("PluginInspect.inspectNativeMcpServer")(function* (
  nativeOptions: NativeMcpOptions,
  connection: Omit<StandaloneMcpOptions, "name">,
  input: FidePluginsInspectNativeMcpInput,
) {
  const { server, transport } = yield* resolveNativeMcp(nativeOptions, input);
  return yield* inspectMcpTransport(
    {
      ...connection,
      native: true,
      name: server.name,
      cwd: server.scope === "project" ? nativeOptions.projectRoot : undefined,
    },
    transport,
  ).pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));
});

export const callNativeMcpTool = Effect.fn("PluginInspect.callNativeMcpTool")(function* (
  nativeOptions: NativeMcpOptions,
  connection: Omit<StandaloneMcpOptions, "name">,
  input: FidePluginsCallNativeMcpToolInput,
) {
  const { server, transport } = yield* resolveNativeMcp(nativeOptions, input);
  return yield* callMcpTool(
    {
      ...connection,
      native: true,
      name: server.name,
      cwd: server.scope === "project" ? nativeOptions.projectRoot : undefined,
    },
    transport,
    input,
  ).pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));
});
