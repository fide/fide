// oxlint-disable effecttsgo/node-builtin-import -- Scans the repository's source files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

import {
  SERVER_UI_STATUS_MODULES,
  TEST_FILE,
  UI_TEXT_EXCLUDED,
  isServerUiStatusModule,
  isUpstreamUiTextModule,
  uiTextRewrites,
} from "@t3tools/shared/fide/uiTextBuild";

const repo = NodePath.resolve(import.meta.dirname, "../../../..");
const relative = (file: string) => NodePath.relative(repo, file).split(NodePath.sep).join("/");

const sourceFiles = (directory: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !TEST_FILE.test(entry.name) ? [path] : [];
  });

const packageSources = NodeFS.readdirSync(NodePath.join(repo, "packages"))
  .map((name) => NodePath.join(repo, "packages", name, "src"))
  .filter((path) => NodeFS.existsSync(path));
const clientFiles = [
  NodePath.join(repo, "apps/web/src"),
  NodePath.join(repo, "apps/desktop/src"),
  ...packageSources,
]
  .flatMap(sourceFiles)
  .filter(isUpstreamUiTextModule);

const rewritesIn = (file: string) => uiTextRewrites(NodeFS.readFileSync(file, "utf8"), file);

/**
 * Server modules with user-facing status text that the server build leaves alone, and why.
 * Upstream adding such a module fails the test below by naming it: add it to
 * `SERVER_UI_STATUS_MODULES` if every rewritten literal in it is user-facing, or here.
 */
const SERVER_NOT_REWRITTEN: Readonly<Record<string, string>> = {
  "apps/server/src/fide/t3Import/T3Integrations.ts":
    "T3 Code names the source of the imported settings",
  "packages/provider-pi/src/server/mcpExtensionSource.ts":
    "source code of a Pi extension, matched by the Pi parser; not prose",
};
// Provider status modules, plus settings pointers and Connect authorization responses.
const serverStatusCandidates = [
  ...sourceFiles(NodePath.join(repo, "apps/server/src")),
  ...packageSources.flatMap(sourceFiles).filter((file) => file.includes("/server/")),
].filter(
  (file) =>
    /\/server\/status\.ts$|\/provider\/\w+Provider\.ts$/.test(file) ||
    rewritesIn(file).some(([, , upstream]) =>
      /T3 Code settings|T3 Connect authorization/.test(upstream),
    ),
);

/**
 * Every literal the web, desktop and server builds rewrite for users, so an upstream sync shows
 * each new rewrite as a snapshot diff to review: a key, identity or protocol string with a space
 * in it belongs in `UI_TEXT_EXCLUDED`, or the transform's matched-literal rules.
 */
it("snapshots every UI text rewrite", async () => {
  const lines = [
    ...clientFiles,
    ...SERVER_UI_STATUS_MODULES.map((path) => NodePath.join(repo, path)),
  ].flatMap((file) =>
    rewritesIn(file).map(
      ([, , upstream, rewritten]) =>
        `${relative(file)}\n  - ${JSON.stringify(upstream)}\n  + ${JSON.stringify(rewritten)}`,
    ),
  );
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./__snapshots__/uiTextRewrites.txt");
});

it("keeps only exclusions that still apply", () => {
  const stale = Object.keys(UI_TEXT_EXCLUDED).filter((path) => {
    const file = NodePath.join(repo, path);
    return (
      !NodeFS.existsSync(file) || isUpstreamUiTextModule(file) || rewritesIn(file).length === 0
    );
  });
  expect(stale).toEqual([]);
});

it("lists server UI status modules that exist and still have text to rewrite", () => {
  const stale = SERVER_UI_STATUS_MODULES.filter((path) => {
    const file = NodePath.join(repo, path);
    return !NodeFS.existsSync(file) || rewritesIn(file).length === 0;
  });
  expect(stale).toEqual([]);
});

it("names server status modules with T3 wording that the server build does not rewrite", () => {
  const unlisted = serverStatusCandidates
    .filter((file) => !isServerUiStatusModule(file) && rewritesIn(file).length > 0)
    .map(relative)
    .filter((path) => SERVER_NOT_REWRITTEN[path] === undefined);
  expect(unlisted).toEqual([]);
  const stale = Object.keys(SERVER_NOT_REWRITTEN).filter((path) => {
    const file = NodePath.join(repo, path);
    return (
      !NodeFS.existsSync(file) || isServerUiStatusModule(file) || rewritesIn(file).length === 0
    );
  });
  expect(stale).toEqual([]);
});
