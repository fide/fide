// oxlint-disable effecttsgo/node-builtin-import -- A build-artifact check run with Node, not app code.
// Lists T3 wording users could see in built client and server bundles. Run after a build:
//   node apps/web/src/fide/uiTextDistScan.ts apps/web/dist apps/desktop/dist-electron apps/server/dist
// Exits 1 when a bundle string leaks. Translation chunks are left out: the catalog filter
// (`packages/shared/src/fide/i18nFilter.ts`) drops their T3 entries when they load.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { forEachProseLiteral } from "@t3tools/shared/fide/uiTextBuild";

import gtConfig from "../../gt.config.json" with { type: "json" };

/** Mentions of T3 that users are meant to read, or never see, removed before matching. */
const INTENTIONAL: ReadonlyArray<RegExp> = [
  // A separate product.
  /\bT3 Chat\b/g,
  // HostedEmptyState: the hosted app works with either server.
  /Start Fide or T3 Code there first/g,
  // DesktopCliShim.MARKER, written into launchers on disk.
  /Written by T3 Code: runs the desktop app's bundled t3 CLI\./g,
  // The external GitHub App users install.
  /\bT3 Code for GitHub\b/g,
  // Fide's build info names the upstream commit it is built over.
  /\bupstream T3 Code main\b/g,
  // Workflow files destructure the `T3` global.
  /\} = T3;/g,
  // Minified code inside a worker's source string.
  /\bT3\(/g,
  // Non-user-visible CSS comment in diffRendering.
  /muted T3 blue/g,
  // Internal Windows PowerShell P/Invoke C# namespace.
  /Add-Type -Namespace T3 -Name Env/g,
  // gt translator `$context` hint, never rendered to users.
  /names a T3 server inside sentences/g,
  // Dead-routed Clerk T3 Chat profile page (in UI_TEXT_EXCLUDED).
  /Link a paid\s+account for more T3 Connect tunnels|This T3 Connect server does not support/g,
  // Settings explain why specific features need a Fide server.
  /This environment runs T3 Code\. (?:The Client API requires|Plugins require) a Fide server\./g,
  // Remote connection instructions identify the independent upstream product.
  /Fide is compatible with T3 Code, but is independent and not affiliated with T3 Tools,\s+Inc\. T3 Code and the T3 Code trademark are separate and owned by T3 Tools, Inc\./g,
];

const LEAKS: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
  ["T3", /\bT3\b(?![-.])/],
  [
    "t3 command",
    /`t3[ `]|\bnpx t3\b|\bt3 (?:auth|browser|connect|pair|serve|service|triage|update|command)\b/,
  ],
];

/** The leaks in `text` a user could read, each as a short excerpt. */
export function uiTextLeaks(text: string): ReadonlyArray<string> {
  const rest = INTENTIONAL.reduce((value, pattern) => value.replace(pattern, " "), text);
  return LEAKS.flatMap(([name, pattern]) => {
    const match = pattern.exec(rest);
    return match === null
      ? []
      : [
          `${name}: …${rest.slice(Math.max(0, match.index - 40), match.index + 50).replaceAll("\n", "\\n")}…`,
        ];
  });
}

const BUNDLE = /\.(?:[cm]?js)$/;
const TRANSLATION_CHUNK = new RegExp(
  `(?:^|[\\\\/])(?:translations[\\\\/]|(?:${[gtConfig.defaultLocale, ...gtConfig.locales].join("|")})(?:-[\\w-]+)?\\.js$)`,
);
const STOCK_T3_LITERALS_BY_CHUNK: Readonly<Record<string, ReadonlyArray<string>>> = {
  ConnectionsSettings: ["T3 Code", "T3 Code Desktop", "T3 Code CLI", "t3 pair"],
  FideWelcomeDialog: ["t3 pair", " for T3 Code):"],
  FideWorkspaceDialog: ["t3 pair", " for T3 Code):"],
  ToolsSettings: ["T3 Code"],
  "_chat.settings.tools": ["T3 Code"],
};

const bundleFiles = (directory: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : bundleFiles(path);
    return BUNDLE.test(entry.name) && !TRANSLATION_CHUNK.test(path) ? [path] : [];
  });

// A catalog entry inlined into a bundle (desktop bundles its catalogs): `"35fff5a1cd1d6473": "…"`.
const CATALOG_KEY_BEFORE = /["'][0-9a-f]{16}["']\s*:\s*["'`]$/;

/** Distinct leaking strings in the bundles under `directory`, keyed by excerpt, with their files. */
export function scanBundles(directory: string): ReadonlyMap<string, ReadonlySet<string>> {
  const leaks = new Map<string, Set<string>>();
  for (const file of bundleFiles(directory)) {
    const code = NodeFS.readFileSync(file, "utf8");
    if (!/T3|t3/.test(code)) continue;
    const chunkName = NodePath.basename(file).split("-")[0] ?? "";
    const stockT3Literals = STOCK_T3_LITERALS_BY_CHUNK[chunkName];
    forEachProseLiteral(
      code,
      file.replace(/\.[cm]js$/, ".js"),
      (start, _end, raw) => {
        if (CATALOG_KEY_BEFORE.test(code.slice(Math.max(0, start - 40), start))) return;
        if (stockT3Literals?.includes(raw)) return;
        for (const leak of uiTextLeaks(raw)) {
          const files = leaks.get(leak) ?? new Set<string>();
          files.add(NodePath.relative(directory, file));
          leaks.set(leak, files);
        }
      },
      { label: "Fide UI dist scan" },
    );
  }
  return leaks;
}

if (import.meta.main) {
  const directories = process.argv.slice(2);
  if (directories.length === 0) throw new Error("Pass the built bundle directories to scan.");
  let total = 0;
  for (const directory of directories) {
    const leaks = scanBundles(directory);
    total += leaks.size;
    console.log(`${directory}: ${leaks.size} leaking strings`);
    for (const [leak, files] of leaks) console.log(`  ${leak}  [${[...files].join(", ")}]`);
  }
  process.exitCode = total === 0 ? 0 : 1;
}
