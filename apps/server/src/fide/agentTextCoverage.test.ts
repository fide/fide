// oxlint-disable effecttsgo/node-builtin-import -- Scans the repository's source files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";

import {
  AGENT_TEXT_MODULES,
  TEST_FILE,
  isUpstreamAgentTextModule,
  proseLiterals,
} from "../../../../packages/shared/src/fide/agentTextBuild.ts";

const repo = NodePath.resolve(import.meta.dirname, "../../../..");

// A `t3_*` tool name or the Claude-visible server prefix inside text.
const TOOL_MENTION = /\bt3_[a-z]|mcp__t3-code__/;

/**
 * Upstream modules outside `AGENT_TEXT_MODULES` that mention a `t3_*` tool in text, and why the
 * build leaves them alone. Upstream adding agent text in a new module fails the test below by
 * naming the file: add it to `AGENT_TEXT_MODULES` if every literal in it is agent text, or here
 * with the reason it cannot be.
 */
const NOT_REWRITTEN: Readonly<Record<string, string>> = {
  // Wrapped by hand with `toFideAgentText`: they mix agent text with identities the build must keep.
  "apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts":
    "provider adapter; instruction strings are wrapped by hand",
  "packages/provider-cursor/src/server/adapter.ts":
    "provider adapter; instruction strings are wrapped by hand",
  "packages/provider-opencode/src/server/v2/adapter.ts":
    "provider adapter; instruction strings are wrapped by hand",
  "packages/provider-pi/src/server/mcpExtensionSource.ts":
    "source code of an extension, not prose; its tool names are matched by the Pi parser",
  // Shared with clients, so the server build cannot rewrite them.
  "packages/contracts/src/orchestratorMcp.ts":
    "tool schema descriptions; withFideToolNames rewrites them at registration",
  "packages/contracts/src/worktreeMcp.ts":
    "tool schema descriptions; withFideToolNames rewrites them at registration",
  // Not agent text.
  "packages/ssh/src/tunnel.ts": "shell script template",
  "apps/server/src/persistence/Migrations/149_HomeWidgetInlineWorkOutput.ts":
    "SQL migration matching dynamic_tool payload JSON",
};

const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "fide", "testkit", "fixtures"]);

const sourceFiles = (directory: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !TEST_FILE.test(entry.name) ? [path] : [];
  });

const upstreamSourceRoots = [
  NodePath.join(repo, "apps/server/src"),
  ...NodeFS.readdirSync(NodePath.join(repo, "packages"))
    .map((name) => NodePath.join(repo, "packages", name, "src"))
    .filter((path) => NodeFS.existsSync(path)),
];

const mentionsToolInText = (file: string): boolean => {
  const code = NodeFS.readFileSync(file, "utf8");
  return (
    TOOL_MENTION.test(code) && proseLiterals(code, file).some((text) => TOOL_MENTION.test(text))
  );
};

const relative = (file: string) => NodePath.relative(repo, file).split(NodePath.sep).join("/");

it("names upstream modules with agent text that the build does not rewrite", () => {
  const unlisted = upstreamSourceRoots
    .flatMap(sourceFiles)
    .filter((file) => !isUpstreamAgentTextModule(file) && mentionsToolInText(file))
    .map(relative)
    .filter((file) => NOT_REWRITTEN[file] === undefined);
  expect(unlisted).toEqual([]);
});

it("keeps only exclusions that still apply", () => {
  const stale = Object.keys(NOT_REWRITTEN).filter((file) => {
    const path = NodePath.join(repo, file);
    return !NodeFS.existsSync(path) || isUpstreamAgentTextModule(path) || !mentionsToolInText(path);
  });
  expect(stale).toEqual([]);
});

it("lists agent-text modules that exist", () => {
  const missing = AGENT_TEXT_MODULES.filter((entry) => {
    const path = NodePath.join(repo, entry);
    if (!NodeFS.existsSync(path)) return true;
    return entry.endsWith("/") && sourceFiles(path).length === 0;
  });
  expect(missing).toEqual([]);
});
