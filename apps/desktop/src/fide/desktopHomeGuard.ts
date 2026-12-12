// oxlint-disable effecttsgo/node-builtin-import -- Runs synchronously at desktop startup before Electron writes state.
import * as NodePath from "node:path";
import * as Option from "effect/Option";

import { applyFideEnvOverrides } from "@t3tools/shared/fide/env";
import {
  type FideHomeCheckResult,
  isInsideStockT3Home,
  validateFideHome,
} from "@t3tools/shared/fide/homeGuard";

import { resolveDesktopBaseDir, resolveDesktopStateDir } from "../app/DesktopStatePaths.ts";

/**
 * Applies `FIDE_*` environment overrides for the desktop app, drops an inherited `T3CODE_HOME`
 * inside `~/.t3`, and validates the resolved Fide home before Electron writes settings or logs.
 */
export function prepareDesktopFideHome(
  env: Record<string, string | undefined>,
  homeDir: string,
  options?: { readonly writeMarker?: boolean },
): FideHomeCheckResult & { readonly baseDir: string; readonly stateDir: string } {
  applyFideEnvOverrides(env, { includeHome: false });

  const explicitFideHome = env.FIDE_HOME?.trim();
  const inheritedT3Home = env.T3CODE_HOME?.trim();
  if (explicitFideHome) {
    env.T3CODE_HOME = explicitFideHome;
  } else if (inheritedT3Home && isInsideStockT3Home(inheritedT3Home, homeDir)) {
    delete env.T3CODE_HOME;
  }

  const t3Home = Option.fromUndefinedOr(env.T3CODE_HOME?.trim() || undefined);
  const isDevelopment = Boolean(env.VITE_DEV_SERVER_URL?.trim());
  const baseDir = resolveDesktopBaseDir({
    homeDirectory: homeDir,
    joinPath: NodePath.join,
    t3Home,
  });
  const stateDir = resolveDesktopStateDir({
    baseDir,
    isDevelopment,
    joinPath: NodePath.join,
    t3Home,
  });
  const result = validateFideHome({
    baseDir,
    dbPath: NodePath.join(stateDir, "statev2.sqlite"),
    homeDir,
    writeMarker: options?.writeMarker ?? true,
  });
  return { ...result, baseDir, stateDir };
}
