// @effect-diagnostics nodeBuiltinImport:off -- Tests the build plugin against repository files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { AGENT_TEXT_MODULES } from "./agentTextBuild.ts";
import {
  SERVER_UI_STATUS_MODULES,
  fideServerUiStatusPlugin,
  fideUiTextPlugin,
  isServerUiStatusModule,
  isUpstreamUiTextModule,
  rewriteUiTextLiterals,
} from "./uiTextBuild.ts";

const repo = NodePath.resolve(import.meta.dirname, "../../../..");
const file = (path: string) => NodePath.join(repo, path);
const rewriteFile = (path: string) => {
  const rewritten = rewriteUiTextLiterals(NodeFS.readFileSync(file(path), "utf8"), file(path));
  expect(rewritten, path).toBeDefined();
  return rewritten!.code;
};

describe("rewriteUiTextLiterals", () => {
  it("rewrites <T> text, gt(...) and msg(...) text, and command props", () => {
    const code = [
      "const a = <T>Sign in to T3 Connect for <Var>{x}</Var> in T3 Code.</T>;",
      'const b = gt("Could not reach T3 Connect.");',
      'const c = m(msg("Restart T3 Code on {host}.", { host }));',
      'const d = <RunOnComputer command="t3 connect" />;',
      "const e = <code>t3 auth pairing create</code>;",
      "",
    ].join("\n");
    expect(rewriteUiTextLiterals(code, "x.tsx")?.code).toBe(
      [
        "const a = <T>Sign in to Fide Connect for <Var>{x}</Var> in Fide.</T>;",
        'const b = gt("Could not reach Fide Connect.");',
        'const c = m(msg("Restart Fide on {host}.", { host }));',
        'const d = <RunOnComputer command="fide connect" />;',
        "const e = <code>fide auth pairing create</code>;",
        "",
      ].join("\n"),
    );
  });

  it("keeps keys, comparisons and identifiers", () => {
    const code =
      'const k = { "T3 Code": 1 };\nif (label === "T3 Connect") {}\nconst id = "t3";\nconst r = /T3 Code/;\n';
    expect(rewriteUiTextLiterals(code, "x.ts")).toBeUndefined();
  });

  it("fails loudly on source it cannot parse", () => {
    expect(() => rewriteUiTextLiterals('const a = "T3 Code', "x.ts")).toThrow(/Fide UI text/);
  });

  it("rewrites the Connect removal dialog", () => {
    const code = rewriteFile("apps/web/src/components/clerk/RemoveT3ConnectEnvironmentDialog.tsx");
    expect(code).toContain("Fide Connect settings");
    expect(code).not.toContain("T3 Connect");
  });

  it("keeps HostedEmptyState's intentional sentence and rewrites both command props", () => {
    const code = rewriteFile("apps/web/src/components/HostedEmptyState.tsx");
    expect(code).toContain("Start Fide or T3 Code there first.");
    expect(code).toContain('command="fide connect"');
    expect(code).toContain('command="fide pair"');
    expect(code).not.toContain('command="t3');
  });

  it("rewrites the boot error's triage commands", () => {
    const code = rewriteFile("apps/web/src/lib/bootError.ts");
    expect(code).toContain('"fide triage"');
    expect(code).toContain('const FALLBACK_TRIAGE_COMMAND = "npx fide triage"');
    expect(code).toContain("Fide failed to start");
  });

  it("rewrites Map keys in display translation tables alongside their values", () => {
    const form = rewriteFile("apps/web/src/components/settings/ProviderSettingsForm.tsx");
    expect(form).not.toContain("Leave blank to let T3 Code spawn");
    expect(form).toContain("Leave blank to let Fide spawn");
    const sentences = rewriteFile("packages/client-runtime/src/work-log/t3ToolSentences.ts");
    expect(sentences).not.toContain("T3 thread");
    expect(sentences).toContain("Create\\nCreating\\nCreated\\nFide threads");
  });

  it("rewrites CodexProvider status while keeping CODEX_CLIENT_NAME", () => {
    const code = rewriteFile("apps/server/src/provider/CodexProvider.ts");
    expect(code).toContain('const CODEX_CLIENT_NAME = "T3 Code"');
    expect(code).toContain("Codex is disabled in Fide settings.");
    expect(code).not.toContain("Codex is disabled in T3 Code settings.");
  });
});

describe("module scope", () => {
  it("covers upstream client source, not Fide code, tests, translations, server code or exclusions", () => {
    const included = [
      "apps/web/src/components/HostedEmptyState.tsx",
      "apps/web/src/routes/settings.access.tsx?tsr-split=component",
      "apps/desktop/src/window/DesktopApplicationMenu.ts",
      "packages/client-runtime/src/relay/errorPresentation.ts",
      "packages/provider-opencode/src/settings.ts",
    ];
    const excluded = [
      "apps/web/src/fide/FideConnectHint.tsx",
      "packages/shared/src/fide/uiText.ts",
      "apps/web/src/lib/bootError.test.ts",
      "apps/web/src/i18n/translations/de.ts",
      "packages/provider-pi/src/server/status.ts",
      "apps/server/src/provider/ClaudeProvider.ts",
      "apps/web/src/components/clerk/T3ChatUserProfilePage.tsx",
      "packages/source-control-github/src/shared/definition.ts",
      "apps/web/src/index.css",
    ];
    for (const path of included) expect(isUpstreamUiTextModule(file(path)), path).toBe(true);
    for (const path of excluded) expect(isUpstreamUiTextModule(file(path)), path).toBe(false);
  });

  it("lists server UI status modules apart from agent text", () => {
    expect(SERVER_UI_STATUS_MODULES.filter((path) => AGENT_TEXT_MODULES.includes(path))).toEqual(
      [],
    );
    expect(isServerUiStatusModule(file("packages/provider-pi/src/server/status.ts?v=1"))).toBe(
      true,
    );
    expect(isServerUiStatusModule(file("apps/server/src/provider/CodexProvider.ts"))).toBe(true);
  });

  it("runs before other plugins and only on its own modules", () => {
    const client = fideUiTextPlugin();
    const server = fideServerUiStatusPlugin();
    expect(client.enforce).toBe("pre");
    const code = 'export const a = "T3 Code";\n';
    expect(client.transform(code, file("apps/web/src/a.ts"))?.code).toContain('"Fide"');
    expect(client.transform(code, file("apps/server/src/a.ts"))).toBeUndefined();
    expect(server.transform(code, file("apps/web/src/a.ts"))).toBeUndefined();
  });
});
