// oxlint-disable effecttsgo/node-builtin-import -- Scans the repository's source files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

const repo = NodePath.resolve(import.meta.dirname, "../../../..");

/** Fide's own apps and the code they bundle. `apps/mobile-nitro` is upstream's, not a Fide app. */
const ROOTS = [
  "apps/desktop",
  "apps/mobile/src",
  "apps/server/src",
  "apps/web/src",
  "packages",
  "scripts",
];
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "dist-electron", "dist-exe", "build"]);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;

/**
 * A `t3code` scheme: in a URL (also one built as `"t3code"}://`), a protocol string such as
 * `"t3code:"`, a protocol regex, or a value given to anything named `scheme`.
 */
const T3_SCHEME = new RegExp(
  [
    /t3code(?:-[a-z]+)?["'`]?\}?:\/\//.source,
    /["'`]t3code(?:-[a-z]+)?:["'`]/.source,
    /\/\^t3code[^/]*:\$/.source,
    /scheme\w*\s*[=:(?]\s*[^;]*["'`]t3code/i.source,
  ].join("|"),
  "i",
);

/** Files allowed a `t3code` scheme, and why. Each entry must still match, so stale ones fail. */
const ALLOWED: Readonly<Record<string, string>> = {
  "apps/web/src/fide/cloudConfig.ts":
    "detects a Fide custom frontend hosted by stock T3 Desktop for browser authorization",
  "apps/mobile/src/features/connection/pairing.ts":
    "reads stock T3 servers' `t3code:` pairing QR codes, so they still pair with Fide",
  "scripts/build-desktop-artifact.ts":
    "upstream desktop build config; scripts/fide/desktopBuild.ts replaces its schemes at build time",
};

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...sourceFiles(path));
    } else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) {
      files.push(path);
    }
  }
  return files;
}

function schemeLines(file: string): string[] {
  return NodeFS.readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => {
      const code = line.trim();
      // Comments may still describe upstream's scheme; only code decides what the app uses.
      if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return false;
      return T3_SCHEME.test(code);
    });
}

describe("Fide app link scheme", () => {
  const found = new Map<string, string[]>();
  for (const root of ROOTS) {
    for (const file of sourceFiles(NodePath.join(repo, root))) {
      const lines = schemeLines(file);
      if (lines.length > 0) found.set(NodePath.relative(repo, file), lines);
    }
  }

  it("uses packages/shared/src/fide/appScheme.ts instead of upstream's t3code scheme", () => {
    // After an upstream sync, swap each new literal for the constants in appScheme.ts.
    const unexpected = Object.fromEntries([...found].filter(([file]) => !(file in ALLOWED)));
    expect(unexpected).toEqual({});
  });

  it("allows only files that still use the t3code scheme", () => {
    expect(Object.keys(ALLOWED).filter((file) => !found.has(file))).toEqual([]);
  });
});
