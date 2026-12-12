// oxlint-disable effecttsgo/node-builtin-import -- Exercises desktop home validation against real temp dirs.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { hasFideHomeMarker } from "@t3tools/shared/fide/homeGuard";
import * as Option from "effect/Option";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveDesktopSshCliRunner } from "../ssh/DesktopSshEnvironment.ts";
import { prepareDesktopFideHome } from "./desktopHomeGuard.ts";

const tempDirs: Array<string> = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempHome(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-desktop-home-guard-"));
  tempDirs.push(dir);
  return dir;
}

describe("prepareDesktopFideHome", () => {
  it("ignores inherited T3CODE_HOME inside ~/.t3 and falls back to ~/.fide", () => {
    const homeDir = makeTempHome();
    const stockT3 = NodePath.join(homeDir, ".t3");
    const env: Record<string, string | undefined> = { T3CODE_HOME: stockT3 };

    const result = prepareDesktopFideHome(env, homeDir);
    expect(result.ok).toBe(true);
    expect(result.baseDir).toBe(NodePath.join(homeDir, ".fide"));
    expect(env.T3CODE_HOME).toBeUndefined();
    expect(hasFideHomeMarker(result.baseDir)).toBe(true);
    expect(NodeFS.existsSync(stockT3)).toBe(false);
  });

  it("refuses explicit FIDE_HOME=~/.t3 even when empty and writes nothing there", () => {
    const homeDir = makeTempHome();
    const stockT3 = NodePath.join(homeDir, ".t3");
    const env: Record<string, string | undefined> = { FIDE_HOME: stockT3 };

    const result = prepareDesktopFideHome(env, homeDir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("FIDE_HOME");
    expect(NodeFS.existsSync(stockT3)).toBe(false);
  });

  it("refuses a custom T3 Code home with statev2.sqlite and writes nothing there", () => {
    const homeDir = makeTempHome();
    const customT3 = NodePath.join(homeDir, "custom-t3");
    const dbPath = NodePath.join(customT3, "userdata", "statev2.sqlite");
    NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    NodeFS.writeFileSync(dbPath, "");
    const env: Record<string, string | undefined> = { T3CODE_HOME: customT3 };

    const result = prepareDesktopFideHome(env, homeDir);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain(customT3);
      expect(result.reason).toContain("FIDE_HOME");
    }
    expect(hasFideHomeMarker(customT3)).toBe(false);
  });

  it("marks and accepts an explicit custom Fide home", () => {
    const homeDir = makeTempHome();
    const customFide = NodePath.join(homeDir, "custom-fide");
    const env: Record<string, string | undefined> = { FIDE_HOME: customFide };

    const result = prepareDesktopFideHome(env, homeDir);
    expect(result.ok).toBe(true);
    expect(result.baseDir).toBe(customFide);
    expect(env.T3CODE_HOME).toBe(customFide);
    expect(hasFideHomeMarker(customFide)).toBe(true);
  });

  it("points desktop SSH CLI downloads at fide/fide GitHub Releases by default", () => {
    const fakeEnv = {
      isDevelopment: false,
      appVersion: "0.1.16-nightly.20261212.1",
      devRemoteT3ServerEntryPath: Option.none(),
    } as Parameters<typeof resolveDesktopSshCliRunner>[0];

    expect(resolveDesktopSshCliRunner(fakeEnv, {})).toEqual({
      archiveVersion: "0.1.16-nightly.20261212.1",
      releaseBaseUrl: "https://github.com/fide/fide/releases/download",
    });
    expect(
      resolveDesktopSshCliRunner(fakeEnv, { FIDE_RELEASE_BASE_URL: "https://mirror.example/cli" }),
    ).toEqual({
      archiveVersion: "0.1.16-nightly.20261212.1",
      releaseBaseUrl: "https://mirror.example/cli",
    });
  });
});
