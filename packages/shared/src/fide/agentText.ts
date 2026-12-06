import { T3_MCP_TOOL_NAMES } from "../t3McpToolPresentation.ts";
import { FIDE_MCP_SERVER_NAME, toFideToolName } from "./agentNames.ts";

// Tools agents call that the presentation table does not list.
const UNPRESENTED_TOOL_NAMES = ["t3_feedback", "t3_mcp_server_update", "t3_mcp_servers_read"];

const upstreamToolNames = [...T3_MCP_TOOL_NAMES, ...UNPRESENTED_TOOL_NAMES].filter((name) =>
  name.startsWith("t3_"),
);
// Longest first so `t3_thread_send_attachments` is not cut short at `t3_thread_send`.
upstreamToolNames.sort((a, b) => b.length - a.length);
const upstreamToolWildcards = [
  ...new Set(
    upstreamToolNames
      .map((name) => /^(t3_[a-z0-9]+_)/.exec(name)?.[1])
      .filter((prefix): prefix is string => prefix !== undefined)
      .map((prefix) => `${prefix}\\*`),
  ),
].sort((a, b) => b.length - a.length);
const TOOL_PATTERN = new RegExp(
  `(?<![A-Za-z0-9])(?:${[...upstreamToolNames, ...upstreamToolWildcards].join("|")})(?![A-Za-z0-9_])`,
  "g",
);

/**
 * Exact upstream tokens and the Fide text agents see instead, applied in order. Only these
 * change: `T3CODE_*` variables, `~/.t3` paths, `@t3tools/*` names, and `t3-thread://` links
 * are protocol or state, so they stay as upstream has them.
 */
const AGENT_TEXT_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
  [/mcp__t3-code__/g, `mcp__${FIDE_MCP_SERVER_NAME}__`],
  [/(?<![A-Za-z0-9_-])t3-code(?![A-Za-z0-9_])/g, FIDE_MCP_SERVER_NAME],
  [/<(\/?)t3_code_(orchestration_)?instructions>/g, "<$1fide_$2instructions>"],
  [/\bT3 (?:Code|Connect)\b/g, "Fide"],
  // Not T3 Chat (a separate product), `T3.workflow(…)` (a real global) or `T3-Mode-Limit` (a header).
  [/\bT3\b(?![-.]| Chat)/g, "Fide"],
  [/`t3(?=[ `\\])/g, "`fide"],
];

/**
 * Rewrites T3 Code's names and wording in text an agent reads: its MCP server and tools, and
 * the product name. The server build applies it to upstream's string literals. Never apply it
 * to user text or tool results.
 */
export function toFideAgentText(text: string): string {
  let result = text.replace(TOOL_PATTERN, toFideToolName);
  for (const [pattern, replacement] of AGENT_TEXT_REWRITES) {
    result = result.replace(pattern, replacement);
  }
  return result;
}
