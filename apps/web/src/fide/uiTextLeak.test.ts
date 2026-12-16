// oxlint-disable effecttsgo/node-builtin-import -- Reads upstream source files to transform them.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  forEachProseLiteral,
  isServerUiStatusModule,
  isUpstreamUiTextModule,
  rewriteUiTextLiterals,
} from "@t3tools/shared/fide/uiTextBuild";
import { scanBundles, uiTextLeaks } from "./uiTextDistScan.ts";

const repo = NodePath.resolve(import.meta.dirname, "../../../..");

/**
 * Upstream modules users read a lot of, transformed as the builds do. A leak is a literal the
 * rewrite misses: text assembled from pieces, or a phrase the token table does not know.
 */
const MODULES: ReadonlyArray<string> = [
  "apps/web/src/components/settings/ConnectDeviceApprovalSettings.tsx",
  "apps/web/src/components/settings/LinkMachineSelect.tsx",
  "apps/web/src/components/settings/ConnectionsSettings.tsx",
  "apps/web/src/components/clerk/RemoveT3ConnectEnvironmentDialog.tsx",
  "apps/web/src/lib/bootError.ts",
  "apps/web/src/components/HostedEmptyState.tsx",
  "apps/web/src/components/ServerUpdateAction.tsx",
  "apps/desktop/src/window/DesktopApplicationMenu.ts",
  "packages/provider-opencode/src/settings.ts",
  "packages/client-runtime/src/relay/errorPresentation.ts",
  "packages/client-runtime/src/connection/diagnosis.ts",
  "packages/provider-pi/src/server/status.ts",
];

const shownText = (path: string): ReadonlyArray<string> => {
  const file = NodePath.join(repo, path);
  const source = NodeFS.readFileSync(file, "utf8");
  const code = rewriteUiTextLiterals(source, file)?.code ?? source;
  const texts: string[] = [];
  forEachProseLiteral(code, file, (_start, _end, raw) => void texts.push(raw), {
    jsxText: true,
    skipMatchedLiterals: true,
  });
  return texts;
};

describe("UI text leaks", () => {
  it.each(MODULES)("%s shows users no T3 wording", (path) => {
    const file = NodePath.join(repo, path);
    expect(isUpstreamUiTextModule(file) || isServerUiStatusModule(file)).toBe(true);
    expect(shownText(path).flatMap(uiTextLeaks)).toEqual([]);
  });

  it("matches the wording the leak patterns exist for", () => {
    for (const text of [
      "T3 Code",
      "Sign in to T3 Connect",
      "Run `t3 serve`.",
      "npx t3 triage",
      "t3 connect",
    ]) {
      expect(uiTextLeaks(text), text).not.toEqual([]);
    }
  });

  it("allows intentional mentions", () => {
    for (const text of [
      "Link your T3 Chat account.",
      "Start Fide or T3 Code there first.",
      "Edit t3.json or set T3CODE_HOME.",
    ]) {
      expect(uiTextLeaks(text), text).toEqual([]);
    }
  });

  it("flags bundle strings outside translation chunks", () => {
    const dist = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-ui-dist-"));
    try {
      NodeFS.mkdirSync(NodePath.join(dist, "assets"));
      NodeFS.writeFileSync(
        NodePath.join(dist, "assets/index-abc.js"),
        'const a = "Sign in to Fide Connect";\nconst b = "Run t3 connect here";\n// T3 Code in a comment\n',
      );
      NodeFS.writeFileSync(
        NodePath.join(dist, "assets/pl-abc.js"),
        'export default { a: "T3 Code öffnen" };\n',
      );
      NodeFS.writeFileSync(
        NodePath.join(dist, "assets/FideWorkspaceDialog-abc.js"),
        'const cmd = "t3 pair"; const product = " for T3 Code):";',
      );
      expect([...scanBundles(dist).keys()]).toEqual(["t3 command: …Run t3 connect here…"]);
    } finally {
      NodeFS.rmSync(dist, { recursive: true, force: true });
    }
  });
});
