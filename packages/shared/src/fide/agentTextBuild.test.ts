// @effect-diagnostics nodeBuiltinImport:off -- Tests the build plugin, which resolves repository paths.
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  type ProseLiteralOptions,
  forEachProseLiteral,
  isUpstreamAgentTextModule,
  proseLiterals,
  rewriteAgentTextLiterals,
} from "./agentTextBuild.ts";

const repo = NodePath.resolve(import.meta.dirname, "../../../..");

describe("rewriteAgentTextLiterals", () => {
  it("rewrites text in strings and templates, around interpolations", () => {
    const code =
      'const a = "Use T3 Code tools.";\nconst b = `## T3 Code orchestration ${x ? `call \\`t3_thread_read\\` now` : "no"} via T3 tools`;\n';
    expect(rewriteAgentTextLiterals(code, "x.ts")?.code).toBe(
      'const a = "Use Fide tools.";\nconst b = `## Fide orchestration ${x ? `call \\`fide_thread_read\\` now` : "no"} via Fide tools`;\n',
    );
  });

  it("rewrites an instructions tag and the MCP prefix that sit beside an interpolation", () => {
    const code =
      "const a = `<t3_code_orchestration_instructions>${x}</t3_code_orchestration_instructions>`;\nconst b = `mcp__t3-code__${tool}`;\n";
    expect(rewriteAgentTextLiterals(code, "x.ts")?.code).toBe(
      "const a = `<fide_orchestration_instructions>${x}</fide_orchestration_instructions>`;\nconst b = `mcp__fide__${tool}`;\n",
    );
  });

  it("lists the prose literals", () => {
    expect(
      proseLiterals('const a = "Use T3 Code.";\nconst k = "t3_thread_read";\n', "x.ts"),
    ).toEqual(["Use T3 Code."]);
  });

  it("keeps keys, regexes, comments and types", () => {
    const code =
      '// T3 Code\nconst k: "t3_thread_read" = "t3_thread_read";\nconst s = "t3-code";\nconst r = /T3 Code/;\n';
    expect(rewriteAgentTextLiterals(code, "x.ts")).toBeUndefined();
  });

  it("fails loudly on source it cannot parse", () => {
    expect(() => rewriteAgentTextLiterals('const a = "T3 Code', "x.ts")).toThrow(/could not parse/);
  });
});

describe("isUpstreamAgentTextModule", () => {
  it("covers only the listed agent-text modules", () => {
    const file = (path: string) => NodePath.join(repo, path);
    const included = [
      "packages/provider-core/src/server/orchestrationInstructions.ts",
      "apps/server/src/mcp/toolkits/thread/tools.ts?v=1",
    ];
    const excluded = [
      "apps/server/src/mcp/toolkits/thread/tools.test.ts",
      "apps/server/src/provider/CodexProvider.ts",
      "packages/shared/src/t3McpToolPresentation.ts",
      "apps/server/src/fide/cli.ts",
    ];
    for (const path of included) expect(isUpstreamAgentTextModule(file(path))).toBe(true);
    for (const path of excluded) expect(isUpstreamAgentTextModule(file(path))).toBe(false);
    expect(isUpstreamAgentTextModule("/elsewhere/packages/provider-core/src/server/x.ts")).toBe(
      false,
    );
  });
});

describe("forEachProseLiteral options", () => {
  const collect = (code: string, options: ProseLiteralOptions) => {
    const found: string[] = [];
    forEachProseLiteral(code, "x.tsx", (_start, _end, raw) => void found.push(raw), options);
    return found;
  };

  it("visits JSX text, split around expressions and child elements, only when asked", () => {
    const code = "const a = <T>Hello T3 Code <b>t3</b> {name} again</T>;\n";
    expect(collect(code, { jsxText: true })).toEqual(["Hello T3 Code ", "t3", " again"]);
    expect(collect(code, {})).toEqual([]);
  });

  it("visits JSX attribute strings and template text", () => {
    const code = 'const a = <C command="t3 pair" label={`Use T3 Code ${x} now`} />;\n';
    expect(collect(code, { jsxText: true, skipMatchedLiterals: true })).toEqual([
      "t3 pair",
      "Use T3 Code ",
      " now",
    ]);
  });

  it("skips literals a program matches rather than shows", () => {
    const code = [
      'const o = { "T3 Code": 1, k: "T3 Code value" };',
      'if (x === "T3 Code" || y !== `T3 Code`) {}',
      'switch (x) { case "T3 Code": break; }',
      'x.includes("T3 Code"); x.startsWith("T3 Code");',
      'const m = new Map([["T3 Code", "T3 Code shown"]]);',
      'type Q = "T3 Code";',
      'import t from "./T3 Code.ts";',
      "",
    ].join("\n");
    expect(collect(code, { skipMatchedLiterals: true })).toEqual([
      "T3 Code value",
      "T3 Code shown",
    ]);
    expect(collect(code, {}).length).toBeGreaterThan(2);
  });
});
