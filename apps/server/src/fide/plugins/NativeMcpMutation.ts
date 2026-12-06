// @effect-diagnostics nodeBuiltinImport:off -- Surgical replacement requires host filesystem paths and modes.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import {
  FidePluginError,
  McpServerName,
  type FidePluginsMoveNativeMcpToFideInput,
  type FidePluginsRemoveNativeMcpInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { createScanner, parseTree } from "jsonc-parser";
import { lock } from "proper-lockfile";
import { parse as parseToml } from "smol-toml";

import type { ServerSettingsService } from "../../serverSettings.ts";
import {
  nativeMcpError,
  nativeMcpValue,
  type readNativeMcpFile,
  parseNativeMcp,
  resolveNativeMcp,
  type NativeMcpOptions,
} from "./NativeMcpConfigs.ts";

const isPluginError = Schema.is(FidePluginError);
const isMcpServerName = Schema.is(McpServerName);
const mutationError = (error: unknown) =>
  isPluginError(error)
    ? error
    : nativeMcpError(
        "Could not safely write the provider configuration. Check its file permissions and try again.",
      );
const notEditable = () =>
  nativeMcpError(
    "Provider configuration is not-editable with a surgical removal. Edit the entry in the provider configuration directly.",
  );

const spliceJson = (text: string, keys: readonly string[]): string => {
  let node = parseTree(text, [], { allowTrailingComma: true });
  for (const key of keys) {
    node = node?.children?.findLast((property) => property.children?.[0]?.value === key)
      ?.children?.[1];
  }
  const property = node?.parent;
  const siblings = property?.parent?.children;
  if (property === undefined || siblings === undefined) throw notEditable();
  const commaAfter = (offset: number) => {
    const scanner = createScanner(text, true);
    scanner.setPosition(offset);
    scanner.scan();
    const token = scanner.getTokenOffset();
    return text[token] === "," ? token : undefined;
  };
  const start = property.offset;
  const end = start + property.length;
  const nextComma = commaAfter(end);
  const previous = siblings[siblings.indexOf(property) - 1];
  const comma =
    nextComma ??
    (previous === undefined ? undefined : commaAfter(previous.offset + previous.length));
  const removeEnd =
    nextComma !== undefined && text.slice(end, nextComma).trim() === "" ? nextComma + 1 : end;
  let from = text.lastIndexOf("\n", start - 1) + 1;
  const newline = text.indexOf("\n", removeEnd);
  let to = newline < 0 ? text.length : newline + 1;
  if (text.slice(from, start).trim() || text.slice(removeEnd, to).trim()) {
    from = start;
    to = removeEnd;
  }
  const spliced = text.slice(0, from) + text.slice(to);
  if (comma === undefined || (comma >= from && comma < to)) return spliced;
  const at = comma < from ? comma : comma - (to - from);
  return spliced.slice(0, at) + spliced.slice(at + 1);
};

const tomlKey = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|[\w-]+)`;
const dottedKey = `${tomlKey}(?:\\s*\\.\\s*${tomlKey})*`;
const tomlHeader = new RegExp(`^\\s*\\[\\[?\\s*(${dottedKey})\\s*\\]\\]?\\s*(?:#.*)?$`);
const tomlAssignment = new RegExp(`^\\s*(${dottedKey})\\s*=`);

const tomlPath = (key: string): string[] => {
  let value: unknown = parseToml(`${key} = true`);
  const parts: string[] = [];
  while (typeof value === "object" && value !== null) {
    const part = Object.keys(value)[0];
    if (part === undefined) break;
    parts.push(part);
    value = nativeMcpValue(value, [part]);
  }
  return parts;
};

const spliceToml = (text: string, keys: readonly string[]): string => {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const kept: string[] = [];
  let table: string[] = [];
  let inRemovedTable = false;
  let pending: string[] = [];
  const matches = (path: readonly string[]) => keys.every((key, index) => key === path[index]);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const header = tomlHeader.exec(line.trimEnd())?.[1];
    if (header !== undefined) {
      kept.push(...pending);
      pending = [];
      table = tomlPath(header);
      inRemovedTable = matches(table);
      if (!inRemovedTable) kept.push(line);
      continue;
    }
    const assignment = tomlAssignment.exec(line)?.[1];
    if (assignment === undefined) {
      if (inRemovedTable) pending.push(line);
      else kept.push(line);
      continue;
    }
    pending = [];
    const path = [...table, ...tomlPath(assignment)];
    if (path.length === 1 && path[0] === keys[0]) throw notEditable();
    let statement = line;
    for (;;) {
      try {
        parseToml(statement);
        break;
      } catch {
        const continuation = lines[++index];
        if (continuation === undefined) throw notEditable();
        statement += continuation;
      }
    }
    if (!inRemovedTable && !matches(path)) kept.push(statement);
  }
  kept.push(...pending);
  return kept.join("");
};

const withoutEntry = (parsed: unknown, keys: readonly string[], prune: boolean): unknown => {
  const key = keys[0];
  if (key === undefined || typeof parsed !== "object" || parsed === null) throw notEditable();
  const entries = Object.entries(parsed).flatMap(([name, value]) => {
    if (name !== key) return [[name, value]];
    if (keys.length === 1) return [];
    const child = withoutEntry(value, keys.slice(1), prune);
    return prune && child !== null && typeof child === "object" && Object.keys(child).length === 0
      ? []
      : [[name, child]];
  });
  return Object.setPrototypeOf(Object.fromEntries(entries), Object.getPrototypeOf(parsed));
};

const replaceFile = async (
  file: Awaited<ReturnType<typeof readNativeMcpFile>>,
  filePath: string,
  next: string,
) => {
  const { realPath, bytes } = file;
  const suffix = NodeCrypto.randomUUID();
  const temporary = `${realPath}.${suffix}.tmp`;
  const backup = `${filePath}.${suffix}.bak.tmp`;
  const unchanged = async () =>
    (await NodeFSP.realpath(filePath)) === realPath &&
    (await NodeFSP.readFile(realPath)).equals(bytes);
  const { mode } = await NodeFSP.stat(realPath);
  const prepare = async (target: string, content: string | Buffer, permissions: number) => {
    const handle = await NodeFSP.open(target, "wx", permissions);
    try {
      await handle.writeFile(content, "utf8");
      await handle.chmod(permissions);
      await handle.sync();
    } finally {
      await handle.close();
    }
  };
  try {
    await prepare(temporary, next, mode & 0o7777);
    await prepare(backup, bytes, 0o600);
    if (!(await unchanged())) return false;
    await NodeFSP.rename(backup, `${filePath}.bak`);
    if (!(await unchanged())) return false;
    await NodeFSP.rename(temporary, realPath);
    return true;
  } finally {
    await NodeFSP.rm(temporary, { force: true });
    await NodeFSP.rm(backup, { force: true });
  }
};

const removals = Semaphore.makeUnsafe(1);

export const removeNativeMcp = Effect.fn("NativeMcpMutation.remove")(function* (
  options: NativeMcpOptions,
  input: FidePluginsRemoveNativeMcpInput,
) {
  const initial = yield* resolveNativeMcp(options, input);
  return yield* removals.withPermits(1)(
    Effect.scoped(
      Effect.gen(function* () {
        if (initial.candidate.claudeLock) {
          yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: () =>
                lock(input.filePath, {
                  realpath: false,
                  stale: 2 ** 30,
                  retries: { retries: 4, minTimeout: 50, maxTimeout: 250 },
                }),
              catch: () =>
                nativeMcpError(
                  "Could not lock the Claude configuration. Try again when Claude finishes writing.",
                ),
            }),
            (release) => Effect.promise(() => release()),
          );
        }
        for (let attempt = 0; attempt < 3; attempt++) {
          const current = yield* resolveNativeMcp(options, input);
          const changed = yield* Effect.tryPromise({
            try: async () => {
              const isToml = input.format === "toml";
              const next = isToml
                ? spliceToml(current.text, input.keyPath)
                : spliceJson(current.text, input.keyPath);
              const parsed = parseNativeMcp(next, input.format);
              if (
                ![false, ...(isToml ? [true] : [])].some((prune) =>
                  NodeUtil.isDeepStrictEqual(
                    parsed,
                    withoutEntry(current.parsed, input.keyPath, prune),
                  ),
                )
              ) {
                throw notEditable();
              }
              return replaceFile(current, input.filePath, next);
            },
            catch: mutationError,
          }).pipe(Effect.uninterruptible);
          if (changed) return { removedFrom: input.filePath };
        }
        return yield* nativeMcpError(
          "The provider file changed while saving. Refresh the list and try again.",
        );
      }),
    ),
  );
});

const saves = Semaphore.makeUnsafe(1);

export const moveNativeMcpToFide = Effect.fn("NativeMcpMutation.move")(function* (
  options: NativeMcpOptions,
  settings: Pick<
    ServerSettingsService["Service"],
    "getSettings" | "updateSettings" | "updateProjectMcpServer"
  >,
  input: FidePluginsMoveNativeMcpToFideInput,
) {
  const { projectId, targetScope } = input;
  if (targetScope === "project" && (projectId === undefined || options.projectRoot === undefined)) {
    return yield* nativeMcpError("Select a registered project to save the MCP server.");
  }
  const savedName = yield* saves.withPermits(1)(
    Effect.gen(function* () {
      const { server, transport } = yield* resolveNativeMcp(options, input);
      const name = input.serverName ?? server.name;
      if (!isMcpServerName(name)) {
        return yield* nativeMcpError(
          "Choose a valid Fide MCP server name using letters, digits, underscores or hyphens.",
        );
      }
      if (transport.type === "http") {
        const url = new URL(transport.url);
        if (url.username || url.password || url.search || url.hash) {
          return yield* nativeMcpError(
            "This MCP URL contains credentials or URL parameters. Configure the server in Fide with a clean URL and sensitive headers.",
          );
        }
      }
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(() => nativeMcpError("Could not read Fide MCP settings.")),
      );
      const existing =
        targetScope === "project" && projectId !== undefined
          ? (current.projectSettingsOverrides[projectId]?.mcpServers ?? {})
          : current.mcpServers;
      if (Object.hasOwn(existing, name))
        return yield* nativeMcpError(
          `MCP server "${name}" already exists at the target scope. Choose another name.`,
        );
      const config = { enabled: server.disabled !== true, transport };
      yield* (
        targetScope === "project" && projectId !== undefined
          ? settings.updateProjectMcpServer(projectId, name, config)
          : settings.updateSettings({ mcpServers: { [name]: config } })
      ).pipe(
        Effect.mapError(() =>
          nativeMcpError(`Could not save MCP server "${name}" to Fide settings.`),
        ),
      );
      return name;
    }),
  );
  if (!input.removeFromProvider) return { savedName };
  const removed = yield* removeNativeMcp(options, input).pipe(
    Effect.mapError((error) =>
      nativeMcpError(
        `MCP server "${savedName}" was saved to Fide. The provider entry was not removed: ${error.message}`,
      ),
    ),
  );
  return { savedName, ...removed };
});
