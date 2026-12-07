// @effect-diagnostics nodeBuiltinImport:off -- Native mutation tests use isolated OS files and modes.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsError } from "@t3tools/contracts";
import { expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { scanNativeMcp, type NativeMcpOptions } from "./NativeMcpConfigs.ts";
import { moveNativeMcpToFide, removeNativeMcp, setNativeMcpEnabled } from "./NativeMcpMutation.ts";

const fixture = Effect.fn("NativeMcpMutation.testFixture")(function* (name: string, text: string) {
  const homeDir = yield* Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fide-native-edit-"))),
    (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
  const filePath = NodePath.join(homeDir, name);
  yield* Effect.promise(async () => {
    await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
    await NodeFSP.writeFile(filePath, text, { mode: 0o640 });
  });
  return { homeDir, filePath, options: { homeDir, env: {} } };
});

const find = (options: NativeMcpOptions) =>
  scanNativeMcp(options).pipe(
    Effect.map(({ entries }) => {
      const entry = entries.find(({ server }) => server.name === "x");
      if (entry === undefined) throw new Error("Fixture did not contain x");
      return entry.server;
    }),
  );

const findBackups = async (filePath: string) => {
  const dir = NodePath.dirname(filePath);
  const base = NodePath.basename(filePath);
  const pattern = new RegExp(
    `^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d{4}-\\d{2}-\\d{2}-\\d{4}-UTC\\.bak$`,
  );
  return (await NodeFSP.readdir(dir))
    .filter((entry) => pattern.test(entry))
    .map((entry) => NodePath.join(dir, entry));
};

it.effect(
  "preserves JSONC comments, order, line endings, symlink and file mode with a private backup",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const text =
          '{\r\n  "mcpServers": {\r\n    "x": {"command":"node"},\r\n    // Keep this comment\r\n    "y": {"command":"uvx"},\r\n  },\r\n  "last": 1\r\n}\r\n';
        const { homeDir, filePath, options } = yield* fixture(".claude.json", text);
        const target = NodePath.join(homeDir, "target.json");
        yield* Effect.promise(async () => {
          await NodeFSP.rm(filePath);
          await NodeFSP.writeFile(target, text, { mode: 0o640 });
          await NodeFSP.symlink(target, filePath);
        });
        expect(yield* removeNativeMcp(options, yield* find(options))).toEqual({
          removedFrom: filePath,
        });
        yield* Effect.promise(async () => {
          expect(await NodeFSP.readFile(filePath, "utf8")).toBe(
            text.replace('    "x": {"command":"node"},\r\n', ""),
          );
          const backups = await findBackups(filePath);
          expect(backups).toHaveLength(1);
          expect(await NodeFSP.readFile(backups[0]!, "utf8")).toBe(text);
          expect((await NodeFSP.stat(backups[0]!)).mode & 0o777).toBe(0o600);
          expect((await NodeFSP.stat(target)).mode & 0o777).toBe(0o640);
          expect((await NodeFSP.lstat(filePath)).isSymbolicLink()).toBe(true);
        });
      }),
    ),
);

it.effect(
  "removes TOML tables, subtables and dotted entries while preserving the next table's comments",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const source of [
          '[mcp_servers."x"]\r\ncommand = "node"\r\nargs = [\r\n  "x",\r\n]\r\n[mcp_servers.x.env]\r\nTOKEN = "private"\r\n',
          'mcp_servers.x.command = "node"\r\nmcp_servers.x.env.TOKEN = "private"\r\n',
        ]) {
          const kept = '\r\n# Kept with y\r\n[mcp_servers.y]\r\ncommand = "uvx"\r\n';
          const { filePath, options } = yield* fixture(".codex/config.toml", source + kept);
          yield* removeNativeMcp(options, yield* find(options));
          yield* Effect.promise(async () => {
            expect(await NodeFSP.readFile(filePath, "utf8")).toBe(kept);
            const backups = await findBackups(filePath);
            expect(backups).toHaveLength(1);
            expect(await NodeFSP.readFile(backups[0]!, "utf8")).toBe(source + kept);
          });
        }
      }),
    ),
);

it.effect("refuses inline root tables and stale fingerprints", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const text = 'mcp_servers = { x = { command = "node" }, y = { command = "uvx" } }\n';
      const { filePath, options } = yield* fixture(".codex/config.toml", text);
      const server = yield* find(options);
      expect((yield* removeNativeMcp(options, server).pipe(Effect.flip)).message).toContain(
        "not-editable",
      );
      const updated = text.replace("node", "bun");
      yield* Effect.promise(async () => {
        expect(await findBackups(filePath)).toEqual([]);
        await NodeFSP.writeFile(filePath, updated);
      });
      expect((yield* removeNativeMcp(options, server).pipe(Effect.flip)).message).toContain(
        "changed",
      );
      expect(yield* Effect.promise(() => NodeFSP.readFile(filePath, "utf8"))).toBe(updated);
    }),
  ),
);

it.effect(
  "saves sensitive settings before removal and leaves the provider entry when saving fails",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const text = '{"mcpServers":{"x":{"command":"node","env":{"TOKEN":"private-value"}}}}';
        const { filePath, options } = yield* fixture(".cursor/mcp.json", text);
        const server = yield* find(options);
        const read = Effect.promise(() => NodeFSP.readFile(filePath, "utf8"));
        const updateSettings = vi.fn(() =>
          read.pipe(
            Effect.map((current) => {
              expect(current).toBe(text);
              return DEFAULT_SERVER_SETTINGS;
            }),
          ),
        );
        const settings = {
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          updateSettings,
          updateProjectMcpServer: () => Effect.die("Wrong target"),
        };
        const input = { ...server, targetScope: "environment" as const, removeFromProvider: true };
        const failure = yield* moveNativeMcpToFide(
          options,
          {
            ...settings,
            updateSettings: () =>
              Effect.fail(
                new ServerSettingsError({
                  operation: "write-file",
                  settingsPath: filePath,
                  cause: "denied",
                }),
              ),
          },
          input,
        ).pipe(Effect.flip);
        expect(failure.message).toContain("Could not save");
        expect(yield* read).toBe(text);
        expect(yield* moveNativeMcpToFide(options, settings, input)).toEqual({
          savedName: "x",
          removedFrom: filePath,
        });
        expect(updateSettings).toHaveBeenCalledWith({
          mcpServers: {
            x: {
              enabled: true,
              transport: {
                type: "stdio",
                command: "node",
                args: [],
                env: [{ name: "TOKEN", value: "private-value", sensitive: true }],
              },
            },
          },
        });
        expect(yield* read).toBe('{"mcpServers":{}}');
      }),
    ),
);

it.effect("toggles enabled state in Claude JSON, Cursor JSON, and Codex TOML", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const claude = yield* fixture(
        ".claude.json",
        '{\n  "mcpServers": {\n    "x": { "command": "node" }\n  }\n}\n',
      );
      expect(
        yield* setNativeMcpEnabled(claude.options, {
          ...(yield* find(claude.options)),
          enabled: false,
        }),
      ).toEqual({ updatedIn: claude.filePath, enabled: false });
      expect((yield* find(claude.options)).disabled).toBe(true);
      expect(
        yield* setNativeMcpEnabled(claude.options, {
          ...(yield* find(claude.options)),
          enabled: true,
        }),
      ).toEqual({ updatedIn: claude.filePath, enabled: true });
      expect((yield* find(claude.options)).disabled).toBeUndefined();

      const cursor = yield* fixture(
        ".cursor/mcp.json",
        '{\n  "mcpServers": {\n    "x": { "command": "node" }\n  }\n}\n',
      );
      yield* setNativeMcpEnabled(cursor.options, {
        ...(yield* find(cursor.options)),
        enabled: false,
      });
      expect((yield* find(cursor.options)).disabled).toBe(true);
      yield* setNativeMcpEnabled(cursor.options, {
        ...(yield* find(cursor.options)),
        enabled: true,
      });
      expect((yield* find(cursor.options)).disabled).toBeUndefined();

      const codex = yield* fixture(
        ".codex/config.toml",
        '[mcp_servers.x]\ncommand = "node"\n\n[mcp_servers.y]\ncommand = "uvx"\n',
      );
      yield* setNativeMcpEnabled(codex.options, {
        ...(yield* find(codex.options)),
        enabled: false,
      });
      expect((yield* find(codex.options)).disabled).toBe(true);
      yield* setNativeMcpEnabled(codex.options, {
        ...(yield* find(codex.options)),
        enabled: true,
      });
      expect((yield* find(codex.options)).disabled).toBeUndefined();
    }),
  ),
);
