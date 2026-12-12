// oxlint-disable effecttsgo/node-builtin-import -- Exercises filesystem paths and symlinks directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  FIDE_HOME_MARKER,
  hasFideHomeMarker,
  isFideHomeDir,
  isInsideStockT3Home,
  validateFideHome,
} from "./homeGuard.ts";

const tempDirs: Array<string> = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempHome(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-home-guard-"));
  tempDirs.push(dir);
  return dir;
}

describe("fide home guard", () => {
  it("refuses ~/.t3 and paths inside it even when empty, directly or via symlink", () => {
    const homeDir = makeTempHome();
    const stockT3 = NodePath.join(homeDir, ".t3");
    const symlinkHome = NodePath.join(homeDir, ".fide-link");
    NodeFS.symlinkSync(stockT3, symlinkHome);

    expect(isInsideStockT3Home(stockT3, homeDir)).toBe(true);
    expect(isInsideStockT3Home(NodePath.join(stockT3, "dev"), homeDir)).toBe(true);
    expect(isInsideStockT3Home(symlinkHome, homeDir)).toBe(true);
    expect(isInsideStockT3Home(NodePath.join(homeDir, ".t3-other"), homeDir)).toBe(false);

    const direct = validateFideHome({ baseDir: stockT3, homeDir, writeMarker: true });
    expect(direct.ok).toBe(false);
    if (!direct.ok) expect(direct.reason).toContain("FIDE_HOME");
    expect(NodeFS.existsSync(stockT3)).toBe(false);

    const viaLink = validateFideHome({ baseDir: symlinkHome, homeDir, writeMarker: true });
    expect(viaLink.ok).toBe(false);
    expect(NodeFS.existsSync(stockT3)).toBe(false);
  });

  it("refuses an unmarked custom home containing statev2.sqlite and writes nothing there", () => {
    const homeDir = makeTempHome();
    const customT3 = NodePath.join(homeDir, "custom-t3");
    const dbPath = NodePath.join(customT3, "userdata", "statev2.sqlite");
    NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    NodeFS.writeFileSync(dbPath, "");

    const result = validateFideHome({ baseDir: customT3, dbPath, homeDir, writeMarker: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain(customT3);
      expect(result.reason).toContain("FIDE_HOME");
    }
    expect(hasFideHomeMarker(customT3)).toBe(false);
  });

  it("marks a fresh Fide home when writeMarker is true and survives damaged-database recovery", () => {
    const homeDir = makeTempHome();
    const fideHome = NodePath.join(homeDir, ".fide");

    const readOnlyCheck = validateFideHome({ baseDir: fideHome, homeDir, writeMarker: false });
    expect(readOnlyCheck.ok).toBe(true);
    expect(NodeFS.existsSync(fideHome)).toBe(false);

    const writableCheck = validateFideHome({ baseDir: fideHome, homeDir, writeMarker: true });
    expect(writableCheck.ok).toBe(true);
    expect(hasFideHomeMarker(fideHome)).toBe(true);
    expect(isFideHomeDir(fideHome)).toBe(true);

    // Simulate damaged-database recovery: statev2.sqlite remains, fide-state.sqlite is removed.
    const dbPath = NodePath.join(fideHome, "userdata", "statev2.sqlite");
    NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    NodeFS.writeFileSync(dbPath, "");

    const afterRecovery = validateFideHome({
      baseDir: fideHome,
      dbPath,
      homeDir,
      writeMarker: true,
    });
    expect(afterRecovery.ok).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(fideHome, FIDE_HOME_MARKER))).toBe(true);
  });

  it("accepts an existing pre-marker Fide home with fide-state.sqlite and backfills the marker", () => {
    const homeDir = makeTempHome();
    const legacyFide = NodePath.join(homeDir, ".fide");
    const dbPath = NodePath.join(legacyFide, "userdata", "statev2.sqlite");
    const fideDbPath = NodePath.join(legacyFide, "userdata", "fide-state.sqlite");
    NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
    NodeFS.writeFileSync(dbPath, "");
    NodeFS.writeFileSync(fideDbPath, "");

    const readOnly = validateFideHome({ baseDir: legacyFide, dbPath, homeDir, writeMarker: false });
    expect(readOnly.ok).toBe(true);
    expect(hasFideHomeMarker(legacyFide)).toBe(false);

    const writable = validateFideHome({ baseDir: legacyFide, dbPath, homeDir, writeMarker: true });
    expect(writable.ok).toBe(true);
    expect(hasFideHomeMarker(legacyFide)).toBe(true);
  });
});
