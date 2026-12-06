// @effect-diagnostics nodeBuiltinImport:off -- Runs the probe as the load hook's own Node process.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const repo = NodePath.resolve(import.meta.dirname, "../../../..");

interface Probe {
  readonly samples: ReadonlyArray<{ readonly source: string; readonly text: string }>;
  readonly toolNames: ReadonlyArray<string>;
  readonly aliasNames: ReadonlyArray<string>;
}

/**
 * Agents must see Fide wording. Vitest runs upstream text unchanged, so the text is collected by
 * a child process that loads the upstream modules with the build's rewrite, as `node src/bin.ts`
 * does. A leak means a literal the rewrite does not reach: text assembled from pieces, or a module
 * outside `AGENT_TEXT_MODULES`.
 */
const collect = async (): Promise<Probe> => {
  const { stdout } = await execFile(
    process.execPath,
    [
      "--import",
      NodePath.join(repo, "packages/shared/src/fide/agentTextRegister.ts"),
      NodePath.join(import.meta.dirname, "agentTextProbe.ts"),
    ],
    { cwd: repo, maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(stdout) as Probe;
};

// Names the agent can only find through its shell, or links stock T3 peers still resolve. They are
// removed before matching and never appear in a Fide name.
const ALLOWED: ReadonlyArray<RegExp> = [
  // Environment variables: `T3_ACP_MCP_NODE`, `T3CODE_HOME`, ...
  /\bT3(?:CODE)?_[A-Z0-9_]+/g,
  // Thread links resolve on stock peers, which say `t3-thread://`.
  /\bt3-thread:\/\//g,
  // State directories.
  /~\/\.t3\b/g,
];

const LEAKS: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
  // Not T3 Chat (a separate product), `T3.workflow(…)` (a real global) or `T3-Mode-Limit` (a header).
  ["T3", /\bT3\b(?!-Mode| Chat|\.workflow)/],
  ["T3 Code", /T3 ?Code\b/i],
  ["t3_ tool name", /\bt3_[a-z]/],
  ["t3-code server", /(?<![A-Za-z0-9])t3-code(?![A-Za-z0-9])/],
  ["t3_code_ tag", /t3_code_[a-z_]+/],
  ["t3 command", /`t3(?=[ `\\])/],
  ["bare t3", /\bt3\b/],
];

const leaksIn = (text: string): ReadonlyArray<string> => {
  const allowed = ALLOWED.reduce((rest, pattern) => rest.replace(pattern, " "), text);
  return LEAKS.flatMap(([name, pattern]) => {
    const match = pattern.exec(allowed);
    return match === null
      ? []
      : [
          `${name}: …${allowed.slice(Math.max(0, match.index - 40), match.index + 50).replaceAll("\n", "\\n")}…`,
        ];
  });
};

// Run once: loading every toolkit takes seconds.
let probe: Promise<Probe> | undefined;
const probed = Effect.promise(() => (probe ??= collect()));

it.effect(
  "shows agents no T3 wording in instructions, tool definitions and injected messages",
  () =>
    Effect.gen(function* () {
      const { samples } = yield* probed;
      const leaks = samples.flatMap(({ source, text }) =>
        leaksIn(text).map((leak) => `${source} — ${leak}`),
      );
      expect(leaks).toEqual([]);
    }),
);

it.effect("collects text from each kind of source", () =>
  Effect.gen(function* () {
    const { samples } = yield* probed;
    const sources = samples.map((sample) => sample.source);
    for (const expected of [
      "T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH",
      "t3AcpPromptWithInstructions(deferred proxy, devices)",
      "buildRuntimeInstructions(auto)",
      "pullRequestWatchMessage",
      "restartCancelledBackgroundWorkNote(provider_exit)",
      "tool fide_thread_read description",
    ]) {
      expect(sources).toContain(expected);
    }
    expect(samples.every((sample) => typeof sample.text === "string")).toBe(true);
    // The rewrite ran: the orchestration section says Fide, not that it was empty.
    expect(
      samples.find((sample) => sample.source === "T3_CODE_ORCHESTRATION_INSTRUCTIONS")?.text,
    ).toContain("## Fide orchestration");
  }),
);

it.effect("lists every t3_ tool under its Fide name and keeps the upstream name as an alias", () =>
  Effect.gen(function* () {
    const { toolNames, aliasNames } = yield* probed;
    expect(toolNames.filter((name) => name.startsWith("t3_"))).toEqual([]);
    expect(aliasNames.length).toBeGreaterThan(0);
    for (const alias of aliasNames) {
      expect(toolNames, alias).toContain(`fide_${alias.slice("t3_".length)}`);
    }
    // Tools with no `t3_` prefix keep their names.
    expect(toolNames).toContain("delegate_task");
  }),
);

it("matches the wording the leak patterns exist for", () => {
  for (const text of [
    "## T3 Code orchestration",
    "Use T3 tools.",
    "Call `t3_thread_read`.",
    "mcp__t3-code__device_list",
    "<t3_code_orchestration_instructions>",
    "Run `t3 serve`.",
    "the t3 server",
  ]) {
    expect(leaksIn(text), text).not.toEqual([]);
  }
});

it("allows names that stay as upstream has them", () => {
  for (const text of [
    "Set `T3_ACP_MCP_NODE` and `T3CODE_HOME`.",
    "Open t3-thread://thread-1 or read ~/.t3/userdata.",
    "T3 Chat has its own header, T3-Mode-Limit, and a T3.workflow global.",
  ]) {
    expect(leaksIn(text), text).toEqual([]);
  }
});
