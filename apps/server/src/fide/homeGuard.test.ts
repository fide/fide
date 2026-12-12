// oxlint-disable effecttsgo/node-builtin-import -- Exercises filesystem markers and symlinks directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { FIDE_HOME_MARKER, hasFideHomeMarker } from "@t3tools/shared/fide/homeGuard";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { type CliServerFlags, resolveCliAuthConfig, resolveServerConfig } from "../cli/config.ts";
import { setFideCliActiveForTest } from "./cli.ts";

const tempDirs: Array<string> = [];
afterEach(() => {
  setFideCliActiveForTest(false);
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempHome(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-server-home-guard-"));
  tempDirs.push(dir);
  return dir;
}

const makeFlags = (baseDir: Option.Option<string>, cwd: string): CliServerFlags => ({
  mode: Option.none(),
  port: Option.some(3774),
  host: Option.none(),
  baseDir,
  cwd: Option.some(cwd),
  devUrl: Option.none(),
  noBrowser: Option.none(),
  bootstrapFd: Option.none(),
  autoBootstrapProjectFromCwd: Option.none(),
  logWebSocketEvents: Option.none(),
  tailscaleServeEnabled: Option.none(),
  tailscaleServePort: Option.none(),
  lan: Option.none(),
});

const makeLayer = (homeDir: string, env: Record<string, string> = {}) =>
  Layer.mergeAll(
    NodeServices.layer,
    NetService.layer,
    Layer.succeed(HostProcess.HomeDirectory, homeDir),
    Layer.succeed(HostProcess.Environment, env),
    ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
  );

describe("Fide server home guard in resolveServerConfig", () => {
  it.effect("refuses an empty ~/.t3 (directly and via symlink) without creating directories", () =>
    Effect.gen(function* () {
      setFideCliActiveForTest(true);
      const homeDir = makeTempHome();
      const stockT3 = NodePath.join(homeDir, ".t3");
      const linkHome = NodePath.join(homeDir, "linked-t3");
      NodeFS.symlinkSync(stockT3, linkHome);

      const direct = yield* resolveServerConfig(
        makeFlags(Option.some(stockT3), homeDir),
        Option.none(),
      ).pipe(Effect.provide(makeLayer(homeDir)), Effect.exit);
      expect(Exit.isFailure(direct)).toBe(true);
      expect(NodeFS.existsSync(stockT3)).toBe(false);

      const viaLink = yield* resolveServerConfig(
        makeFlags(Option.some(linkHome), homeDir),
        Option.none(),
      ).pipe(Effect.provide(makeLayer(homeDir)), Effect.exit);
      expect(Exit.isFailure(viaLink)).toBe(true);
      expect(NodeFS.existsSync(stockT3)).toBe(false);
    }),
  );

  it.effect(
    "refuses a custom T3 Code home via T3CODE_HOME, --base-dir, and resolveCliAuthConfig",
    () =>
      Effect.gen(function* () {
        setFideCliActiveForTest(true);
        const homeDir = makeTempHome();
        const customT3 = NodePath.join(homeDir, "custom-t3");
        const dbPath = NodePath.join(customT3, "userdata", "statev2.sqlite");
        NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
        NodeFS.writeFileSync(dbPath, "");

        const viaEnv = yield* resolveServerConfig(
          makeFlags(Option.none(), homeDir),
          Option.none(),
        ).pipe(Effect.provide(makeLayer(homeDir, { T3CODE_HOME: customT3 })), Effect.exit);
        expect(Exit.isFailure(viaEnv)).toBe(true);
        expect(hasFideHomeMarker(customT3)).toBe(false);

        const viaFlag = yield* resolveServerConfig(
          makeFlags(Option.some(customT3), homeDir),
          Option.none(),
        ).pipe(Effect.provide(makeLayer(homeDir)), Effect.exit);
        expect(Exit.isFailure(viaFlag)).toBe(true);

        const viaAuth = yield* resolveCliAuthConfig(
          { baseDir: Option.some(customT3) },
          Option.none(),
        ).pipe(Effect.provide(makeLayer(homeDir)), Effect.exit);
        expect(Exit.isFailure(viaAuth)).toBe(true);
      }),
  );

  it.effect(
    "marks a fresh Fide home only when prepareDirectories !== false and survives recovery",
    () =>
      Effect.gen(function* () {
        setFideCliActiveForTest(true);
        const homeDir = makeTempHome();
        const fideHome = NodePath.join(homeDir, "fresh-fide");

        yield* resolveServerConfig(makeFlags(Option.some(fideHome), homeDir), Option.none(), {
          prepareDirectories: false,
        }).pipe(Effect.provide(makeLayer(homeDir)));
        expect(NodeFS.existsSync(fideHome)).toBe(false);

        yield* resolveServerConfig(makeFlags(Option.some(fideHome), homeDir), Option.none()).pipe(
          Effect.provide(makeLayer(homeDir)),
        );
        expect(hasFideHomeMarker(fideHome)).toBe(true);

        // Simulate damaged-database recovery: statev2.sqlite exists, fide-state.sqlite is absent.
        const dbPath = NodePath.join(fideHome, "userdata", "statev2.sqlite");
        NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
        NodeFS.writeFileSync(dbPath, "");
        expect(NodeFS.existsSync(NodePath.join(fideHome, FIDE_HOME_MARKER))).toBe(true);

        const afterRecovery = yield* resolveServerConfig(
          makeFlags(Option.some(fideHome), homeDir),
          Option.none(),
        ).pipe(Effect.provide(makeLayer(homeDir)));
        expect(afterRecovery.baseDir).toBe(fideHome);
      }),
  );

  it.effect("leaves upstream unit tests untouched when Fide CLI defaults are inactive", () =>
    Effect.gen(function* () {
      setFideCliActiveForTest(false);
      const homeDir = makeTempHome();
      const stockT3 = NodePath.join(homeDir, ".t3");

      const config = yield* resolveServerConfig(
        makeFlags(Option.some(stockT3), homeDir),
        Option.none(),
        { prepareDirectories: false },
      ).pipe(Effect.provide(makeLayer(homeDir)));
      expect(config.baseDir).toBe(stockT3);
    }),
  );
});
