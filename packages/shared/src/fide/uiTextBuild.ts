// oxlint-disable effecttsgo/node-builtin-import -- Build-time plugin, loaded only by bundler config.
import * as NodePath from "node:path";

import { TEST_FILE, forEachProseLiteral, type ProseLiteralOptions } from "./agentTextBuild.ts";
import { toFideUiText } from "./uiText.ts";

// The scanner the builds use, for checks that run from client packages.
export { TEST_FILE, forEachProseLiteral };

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "../../../..");

const PROSE_OPTIONS: ProseLiteralOptions = {
  jsxText: true,
  skipMatchedLiterals: true,
  label: "Fide UI text",
};

/**
 * Display-text translation Maps whose keys are rewritten strings from another module, so their
 * Map keys must rewrite alongside their values to keep lookups matched.
 */
const REWRITE_MAP_KEYS_MODULES: ReadonlySet<string> = new Set([
  // Matches `error.step.startsWith("downloading the t3 release")` against its own rewritten step text.
  "apps/server/src/cloud/pinnedRuntime.ts",
  "apps/web/src/components/settings/ProviderSettingsForm.tsx",
  "packages/client-runtime/src/work-log/t3ToolSentences.ts",
]);

/**
 * Exact literals kept untouched in specific modules where the rest of the module is user-facing
 * status text.
 */
const KEPT_MODULE_LITERALS: Readonly<Record<string, ReadonlySet<string>>> = {
  // Stock server update commands install t3. Fide servers use a separate command.
  "apps/web/src/versionSkew.ts": new Set([" t3@"]),
  // CODEX_CLIENT_NAME is the client identity the Codex app server records.
  "apps/server/src/provider/CodexProvider.ts": new Set(["T3 Code"]),
};

/**
 * Upstream client modules the UI rewrite leaves alone, and why. Each must still hold text the
 * rewrite would change; `uiTextCoverage.test.ts` fails on a stale entry.
 */
export const UI_TEXT_EXCLUDED: Readonly<Record<string, string>> = {
  "apps/web/src/components/clerk/T3ChatUserProfilePage.tsx":
    "links paid T3 Chat plans to T3 Connect tunnels, which Fide does not offer",
  "packages/source-control-github/src/shared/definition.ts":
    'names the external "T3 Code for GitHub" app users install',
};

/**
 * Server modules whose rewritten text only reaches users, as status, errors and pages: never
 * provider client names, protocol strings or agent text (`AGENT_TEXT_MODULES`). The server
 * bundle and its source loader rewrite these with the UI wording.
 */
export const SERVER_UI_STATUS_MODULES: ReadonlyArray<string> = [
  "apps/server/src/auth/EnvironmentAuth.ts",
  "apps/server/src/auth/McpOAuth.ts",
  "apps/server/src/auth/PairingGrantStore.ts",
  "apps/server/src/cli/update.ts",
  "apps/server/src/cloud/CliTokenManager.ts",
  "apps/server/src/cloud/cliAuthHtml.ts",
  "apps/server/src/cloud/pinnedRuntime.ts",
  "apps/server/src/cloud/selfUpdate.ts",
  "apps/server/src/cloud/servicePreflight.ts",
  "apps/server/src/mcp/McpClientOAuth.ts",
  "apps/server/src/mcp/McpGatewayHttp.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/mcp/McpSignInNotices.ts",
  "apps/server/src/persistence/DatabaseStorage.ts",
  "apps/server/src/persistence/Migrations.ts",
  "apps/server/src/persistence/databaseMigrationHead.ts",
  "apps/server/src/provider/ClaudeProvider.ts",
  "apps/server/src/provider/CodexProvider.ts",
  "apps/server/src/provider/AntigravityProvider.ts",
  "apps/server/src/orchestration-v2/UserFacingErrors.ts",
  "packages/provider-acp-registry/src/server/driver.ts",
  "packages/provider-cursor/src/server/status.ts",
  "packages/provider-cursor/src/server/textGeneration.ts",
  "packages/provider-fx/src/server/status.ts",
  "packages/provider-kiro/src/server/status.ts",
  "packages/provider-muse/src/server/status.ts",
  "packages/provider-opencode/src/server/status.ts",
  "packages/provider-pi/src/server/status.ts",
  "packages/shared/src/codexAuthCallback.ts",
  "packages/shared/src/codexAuthHandoff.ts",
  "packages/shared/src/managedPolicyFile.ts",
  "packages/shared/src/otelEnvironment.ts",
  "packages/shared/src/promptLinks.ts",
  "packages/shared/src/relayClient.ts",
  "packages/shared/src/themeCss.ts",
  "packages/shared/src/usageLimits.ts",
  "packages/source-control-gitcafe/src/server/GitCafePullRequestProvider.ts",
];

const repoPath = (id: string) =>
  NodePath.relative(REPO_ROOT, id.split("?")[0]!).split(NodePath.sep).join("/");

const SKIPPED_SEGMENT = /\/(?:fide|testing|testkit|fixtures|i18n\/translations)\//;
const CLIENT_ROOT = /^(?:apps\/web\/src|apps\/desktop\/src|packages\/[^/]+\/src)\//;

/**
 * Whether web and desktop builds rewrite `id`: upstream client source in `apps/web`,
 * `apps/desktop` and `packages/*` (only modules a client imports reach the transform), except
 * `/server/` code, `src/fide/**`, tests, translations and `UI_TEXT_EXCLUDED`.
 */
export function isUpstreamUiTextModule(id: string): boolean {
  const path = repoPath(id);
  if (!/\.tsx?$/.test(path) || TEST_FILE.test(path)) return false;
  if (!CLIENT_ROOT.test(path) || SKIPPED_SEGMENT.test(path)) return false;
  if (path.startsWith("packages/") && path.includes("/server/")) return false;
  return UI_TEXT_EXCLUDED[path] === undefined;
}

/** Whether the server build rewrites `id` with the UI wording: a `SERVER_UI_STATUS_MODULES` entry. */
export function isServerUiStatusModule(id: string): boolean {
  const path = repoPath(id);
  return !TEST_FILE.test(path) && SERVER_UI_STATUS_MODULES.includes(path);
}

/** Each prose literal in `code` that `toFideUiText` changes, as `[upstream, rewritten]`. */
export function uiTextRewrites(
  code: string,
  filename: string,
): ReadonlyArray<readonly [start: number, end: number, upstream: string, rewritten: string]> {
  if (!/T3|t3/.test(code)) return [];
  const path = repoPath(filename);
  const keptLiterals = KEPT_MODULE_LITERALS[path];
  const options = REWRITE_MAP_KEYS_MODULES.has(path)
    ? { ...PROSE_OPTIONS, skipMatchedLiterals: false }
    : PROSE_OPTIONS;
  const rewrites: Array<readonly [number, number, string, string]> = [];
  forEachProseLiteral(
    code,
    filename,
    (start, end, raw) => {
      if (keptLiterals?.has(raw)) return;
      const text = toFideUiText(raw);
      if (text !== raw) rewrites.push([start, end, raw, text]);
    },
    options,
  );
  return rewrites;
}

/**
 * Applies `toFideUiText` to the string, template and JSX text in TypeScript `code` that reads as
 * text. Returns `undefined` when nothing changes.
 */
export function rewriteUiTextLiterals(
  code: string,
  filename: string,
): { readonly code: string; readonly count: number } | undefined {
  const rewrites = uiTextRewrites(code, filename);
  if (rewrites.length === 0) return undefined;
  let result = code;
  for (const [start, end, , text] of [...rewrites].sort((a, b) => b[0] - a[0])) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  return { code: result, count: rewrites.length };
}

const uiTextPlugin = (name: string, includes: (id: string) => boolean) => ({
  name,
  // Before JSX lowering and React Compiler, so JSX text is still JSX text.
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!includes(id)) return undefined;
    const rewritten = rewriteUiTextLiterals(code, id);
    return rewritten === undefined ? undefined : { code: rewritten.code, map: null };
  },
});

/** Bundler plugin for web and desktop: users see Fide without upstream files being edited. */
export function fideUiTextPlugin() {
  return uiTextPlugin("fide:ui-text", isUpstreamUiTextModule);
}

/** Bundler plugin for the server: status and error text users read says Fide. */
export function fideServerUiStatusPlugin() {
  return uiTextPlugin("fide:server-ui-status", isServerUiStatusModule);
}
