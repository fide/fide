// @effect-diagnostics nodeBuiltinImport:off -- Surgical replacement requires host filesystem paths and modes.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import {
  FidePluginError,
  McpServerName,
  type FideNativeMcpProvider,
  type FidePluginsMoveNativeMcpToFideInput,
  type FidePluginsRemoveNativeMcpInput,
  type FidePluginsSetNativeMcpEnabledInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { applyEdits, createScanner, modify, parseTree } from "jsonc-parser";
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

const backupTimestampUtc = (epochMs: number): string => {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(epochMs));
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}-${pad(parts.hour)}${pad(parts.minute)}-UTC`;
};

const replaceFile = async (
  file: Awaited<ReturnType<typeof readNativeMcpFile>>,
  filePath: string,
  next: string,
  backupTimestamp: string,
) => {
  const { realPath, bytes } = file;
  const suffix = NodeCrypto.randomUUID();
  const temporary = `${realPath}.${suffix}.tmp`;
  const backup = `${filePath}.${suffix}.bak.tmp`;
  const backupTarget = `${filePath}.${backupTimestamp}.bak`;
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
    await NodeFSP.rename(backup, backupTarget);
    if (!(await unchanged())) return false;
    await NodeFSP.rename(temporary, realPath);
    return true;
  } finally {
    await NodeFSP.rm(temporary, { force: true });
    await NodeFSP.rm(backup, { force: true });
  }
};

const JSON_MODIFY_OPTIONS = { formattingOptions: { tabSize: 2, insertSpaces: true } } as const;

const applyJsonModify = (text: string, path: readonly string[], value: unknown): string =>
  applyEdits(text, modify(text, [...path], value, JSON_MODIFY_OPTIONS));

const toggleJsonEnabled = (
  text: string,
  parsed: unknown,
  provider: FideNativeMcpProvider,
  keys: readonly string[],
  enabled: boolean,
): string => {
  const entry = nativeMcpValue(parsed, keys);
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw notEditable();
  const record = entry as Record<string, unknown>;
  let next = text;
  if (provider === "claude") {
    const serverName = keys[keys.length - 1];
    if (serverName === undefined) throw notEditable();
    const disabledPath = [...keys.slice(0, -2), "disabledMcpServers"];
    const existing = nativeMcpValue(parsed, disabledPath);
    const list = Array.isArray(existing)
      ? existing.filter((item): item is string => typeof item === "string" && item !== serverName)
      : [];
    const nextList = enabled ? list : [...list, serverName];
    next = applyJsonModify(
      next,
      disabledPath,
      nextList.length === 0 && existing === undefined ? undefined : nextList,
    );
    if (enabled && record.disabled === true) {
      next = applyJsonModify(next, [...keys, "disabled"], undefined);
    }
    if (enabled && record.enabled === false) {
      next = applyJsonModify(next, [...keys, "enabled"], undefined);
    }
    return next;
  }
  if (provider === "opencode" || typeof record.enabled === "boolean") {
    next = applyJsonModify(next, [...keys, "enabled"], enabled);
    if (enabled && record.disabled === true) {
      next = applyJsonModify(next, [...keys, "disabled"], undefined);
    }
    return next;
  }
  next = applyJsonModify(next, [...keys, "disabled"], enabled ? undefined : true);
  if (enabled && record.enabled === false) {
    next = applyJsonModify(next, [...keys, "enabled"], undefined);
  }
  return next;
};

const toggleTomlEnabled = (text: string, keys: readonly string[], enabled: boolean): string => {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const target = [...keys, "enabled"];
  const exactTable = (path: readonly string[]) =>
    path.length === keys.length && keys.every((key, index) => key === path[index]);
  const exactTarget = (path: readonly string[]) =>
    path.length === target.length && target.every((key, index) => key === path[index]);
  let table: string[] = [];
  let headerLineIndex = -1;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const header = tomlHeader.exec(line.trimEnd())?.[1];
    if (header !== undefined) {
      table = tomlPath(header);
      if (exactTable(table) && headerLineIndex < 0) headerLineIndex = index;
      continue;
    }
    const assignment = tomlAssignment.exec(line)?.[1];
    if (assignment === undefined) continue;
    const path = [...table, ...tomlPath(assignment)];
    if (exactTarget(path)) {
      const eol = line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : "";
      const indent = /^(\s*)/.exec(line)?.[1] ?? "";
      lines[index] = `${indent}${assignment} = ${enabled ? "true" : "false"}${eol}`;
      return lines.join("");
    }
  }
  if (headerLineIndex < 0) throw notEditable();
  const headerLine = lines[headerLineIndex]!;
  const eol = headerLine.endsWith("\r\n") ? "\r\n" : "\n";
  if (!headerLine.endsWith("\n")) lines[headerLineIndex] = `${headerLine}${eol}`;
  lines.splice(headerLineIndex + 1, 0, `enabled = ${enabled ? "true" : "false"}${eol}`);
  return lines.join("");
};

const removals = Semaphore.makeUnsafe(1);

const mutateNativeMcpFile = Effect.fn("NativeMcpMutation.mutateFile")(function* <Result>(
  options: NativeMcpOptions,
  input: FidePluginsRemoveNativeMcpInput,
  transform: (current: Effect.Success<ReturnType<typeof resolveNativeMcp>>) => {
    readonly next: string;
    readonly result: Result;
  },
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
          const backupTimestamp = backupTimestampUtc(yield* Clock.currentTimeMillis);
          const outcome = yield* Effect.tryPromise({
            try: async () => {
              const { next, result } = transform(current);
              const changed = await replaceFile(current, input.filePath, next, backupTimestamp);
              return changed ? { changed: true as const, result } : { changed: false as const };
            },
            catch: mutationError,
          }).pipe(Effect.uninterruptible);
          if (outcome.changed) return outcome.result;
        }
        return yield* nativeMcpError(
          "The provider file changed while saving. Refresh the list and try again.",
        );
      }),
    ),
  );
});

export const removeNativeMcp = Effect.fn("NativeMcpMutation.remove")(function* (
  options: NativeMcpOptions,
  input: FidePluginsRemoveNativeMcpInput,
) {
  return yield* mutateNativeMcpFile(options, input, (current) => {
    const isToml = input.format === "toml";
    const next = isToml
      ? spliceToml(current.text, input.keyPath)
      : spliceJson(current.text, input.keyPath);
    const parsed = parseNativeMcp(next, input.format);
    if (
      ![false, ...(isToml ? [true] : [])].some((prune) =>
        NodeUtil.isDeepStrictEqual(parsed, withoutEntry(current.parsed, input.keyPath, prune)),
      )
    ) {
      throw notEditable();
    }
    return { next, result: { removedFrom: input.filePath } };
  });
});

export const setNativeMcpEnabled = Effect.fn("NativeMcpMutation.setEnabled")(function* (
  options: NativeMcpOptions,
  input: FidePluginsSetNativeMcpEnabledInput,
) {
  return yield* mutateNativeMcpFile(options, input, (current) => {
    const next =
      input.format === "toml"
        ? toggleTomlEnabled(current.text, input.keyPath, input.enabled)
        : toggleJsonEnabled(
            current.text,
            current.parsed,
            input.provider,
            input.keyPath,
            input.enabled,
          );
    parseNativeMcp(next, input.format);
    return { next, result: { updatedIn: input.filePath, enabled: input.enabled } };
  });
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
