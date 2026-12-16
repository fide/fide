// oxlint-disable-next-line effecttsgo/node-builtin-import -- Build-time plugin, loaded only by bundler config.
import * as NodePath from "node:path";

import { parseSync } from "vite-plus";

import { toFideAgentText } from "./agentText.ts";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "../../../..");
export const TEST_FILE = /\.(?:test|spec|testkit|fixture|story)\.[cm]?tsx?$/;
// Identifiers and keys have no whitespace; only text an agent reads does. The exceptions are the
// pieces of agent text that sit beside an interpolation: an instructions tag and the MCP prefix.
const PROSE = /\s|\\[nt]|<\/?t3_code_[a-z_]+>|mcp__t3-code__/;

/**
 * Upstream modules whose text reaches only agents: instructions, MCP tool descriptions and
 * results, and messages the server injects into runs. A path ending in `/` covers a directory.
 * Everything else stays out: clients import shared modules without this rewrite, and other
 * server text names real identities (provider client names, git authors, peer labels, headers).
 */
export const AGENT_TEXT_MODULES: ReadonlyArray<string> = [
  "packages/provider-core/src/server/orchestrationInstructions.ts",
  "packages/provider-core/src/server/runtimeInstructions.ts",
  "packages/provider-core/src/server/handoffBudget.ts",
  "apps/server/src/orchestration-v2/runOutput.ts",
  "apps/server/src/orchestration-v2/RestartBackgroundNote.ts",
  "apps/server/src/orchestration-v2/ContextHandoffService.ts",
  "apps/server/src/orchestration-v2/ContextHandoffDelivery.ts",
  "apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts",
  "apps/server/src/orchestration-v2/pullRequestWatch.ts",
  "apps/server/src/workflows/workflowAgent.ts",
  "apps/server/src/homeWidgets.ts",
  "apps/server/src/peer/remoteQuestion.ts",
  "apps/server/src/peer/RemoteDelegation.ts",
  "apps/server/src/peer/PeerLinkRequests.ts",
  "apps/server/src/peer/PeerForwarding.ts",
  "apps/server/src/peer/handoff/HandoffImport.ts",
  "apps/server/src/preview/ServerBrowser.ts",
  // Shared with clients, but these modules' rewritten text only reaches agents: browser tool
  // errors, sidebar layout MCP guidance, and the reference text the server adds to a prompt
  // for attached threads.
  "packages/contracts/src/previewAutomation.ts",
  "packages/shared/src/composerContextReferences.ts",
  "packages/shared/src/sidebarRowLayout.ts",
  "apps/server/src/mcp/toolkits/",
  "apps/server/src/mcp/threadAccess.ts",
  "apps/server/src/mcp/OrchestratorMcpService.ts",
  "apps/server/src/mcp/ThreadMetadataMcpService.ts",
  "apps/server/src/mcp/WorktreeMcpService.ts",
  "apps/server/src/mcp/delegatedTaskModes.ts",
  "apps/server/src/mcp/McpInvocationContext.ts",
  "apps/server/src/mcp/AcpMcpStdioBridge.ts",
];

interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Whether the build rewrites `id`'s literals: a module in `AGENT_TEXT_MODULES`. */
export function isUpstreamAgentTextModule(id: string): boolean {
  const path = NodePath.relative(REPO_ROOT, id.split("?")[0]!).split(NodePath.sep).join("/");
  if (TEST_FILE.test(path)) return false;
  return AGENT_TEXT_MODULES.some((entry) =>
    entry.endsWith("/") ? path.startsWith(entry) && path.endsWith(".ts") : path === entry,
  );
}

interface TextNode {
  readonly type: "Literal" | "TemplateElement" | "JSXText";
  readonly start: number;
  readonly end: number;
  readonly value: unknown;
}

interface AstNode {
  readonly type?: unknown;
  readonly [key: string]: unknown;
}

// A node and where it sits in its parent: the parent's field, and its index in a list field.
interface Ancestor {
  readonly node: AstNode;
  readonly key: string;
  readonly index: number | undefined;
}

// A string literal's span includes its quotes. A template element's span may include the
// backtick or `}` before it, so its raw text sets the length. JSX text has no delimiters.
const contentSpan = (code: string, node: TextNode): readonly [number, number] | undefined => {
  if (node.type === "JSXText") return [node.start, node.end];
  if (node.type === "Literal") {
    return typeof node.value === "string" ? [node.start + 1, node.end - 1] : undefined;
  }
  const raw = (node.value as { raw?: unknown }).raw;
  if (typeof raw !== "string") return undefined;
  // Text that itself starts with `}`, such as `` `}` ``, when the span excludes the delimiter.
  if (code.slice(node.start, node.end) === raw) return [node.start, node.end];
  const start = code[node.start] === "`" || code[node.start] === "}" ? node.start + 1 : node.start;
  return code.startsWith(raw, start) ? [start, start + raw.length] : undefined;
};

export interface ProseLiteralOptions {
  /** Also visit JSX text. Every JSX text node reads as text, whitespace or not. */
  readonly jsxText?: boolean;
  /**
   * Leave literals a program matches rather than shows: object keys, `===` and `!==` operands,
   * `switch` cases, `.includes`/`.startsWith`/`.endsWith`/`.has`/`.get`/`.indexOf` arguments,
   * `Map` keys, types and module specifiers.
   */
  readonly skipMatchedLiterals?: boolean;
  /** Names the caller in parse errors. */
  readonly label?: string;
}

const KEY_PARENTS = new Set([
  "Property",
  "PropertyDefinition",
  "MethodDefinition",
  "TSPropertySignature",
  "TSEnumMember",
]);
const COMPARISONS = new Set(["===", "!==", "==", "!="]);
const MATCHING_METHODS = new Set(["includes", "startsWith", "endsWith", "has", "get", "indexOf"]);

const calleeMethod = (call: AstNode): string | undefined => {
  const callee = call.callee as AstNode | undefined;
  if (callee?.type !== "MemberExpression" || callee.computed === true) return undefined;
  const property = callee.property as AstNode | undefined;
  return typeof property?.name === "string" ? property.name : undefined;
};

// `ancestors` ends with the literal's parent. A template element is judged by its template.
const isMatchedLiteral = (node: AstNode, ancestors: ReadonlyArray<Ancestor>): boolean => {
  const last = ancestors.length - (node.type === "TemplateElement" ? 2 : 1);
  const at = (up: number): Ancestor | undefined => ancestors[last - up];
  const placement = at(0);
  if (placement === undefined) return false;
  const { node: parent, key } = placement;
  if (KEY_PARENTS.has(parent.type as string) && (key === "key" || key === "id")) return true;
  if (parent.type === "BinaryExpression" && COMPARISONS.has(parent.operator as string)) return true;
  if (parent.type === "SwitchCase" && key === "test") return true;
  if (parent.type === "TSLiteralType") return true;
  if (key === "source" && /^(?:Import|Export)/.test(parent.type as string)) return true;
  if (parent.type === "CallExpression" && key === "arguments") {
    const method = calleeMethod(parent);
    if (method !== undefined && MATCHING_METHODS.has(method)) return true;
  }
  // `new Map([["key", value]])`
  const map = at(2)?.node;
  return (
    parent.type === "ArrayExpression" &&
    placement.index === 0 &&
    at(1)?.node.type === "ArrayExpression" &&
    map?.type === "NewExpression" &&
    (map.callee as AstNode | undefined)?.name === "Map"
  );
};

/** Calls `onProse` with the span of each string or template literal in `code` that reads as text. */
export function forEachProseLiteral(
  code: string,
  filename: string,
  onProse: (start: number, end: number, raw: string) => void,
  options: ProseLiteralOptions = {},
): void {
  const parsed = parseSync(filename, code);
  const label = options.label ?? "Fide agent text";
  if (parsed.errors.length > 0) {
    throw new Error(`${label}: could not parse ${filename}: ${parsed.errors[0]!.message}`);
  }
  const ancestors: Ancestor[] = [];
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const current = node as AstNode;
    if (
      current.type === "Literal" ||
      current.type === "TemplateElement" ||
      (options.jsxText === true && current.type === "JSXText")
    ) {
      const span = contentSpan(code, node as TextNode);
      if (span === undefined && current.type === "TemplateElement") {
        throw new Error(`${label}: unexpected template span in ${filename}`);
      }
      const raw = span === undefined ? "" : code.slice(span[0], span[1]);
      const isProse = current.type === "JSXText" ? raw.trim() !== "" : PROSE.test(raw);
      if (
        span !== undefined &&
        isProse &&
        !(options.skipMatchedLiterals === true && isMatchedLiteral(current, ancestors))
      ) {
        onProse(span[0], span[1], raw);
      }
    }
    for (const [key, child] of Object.entries(current)) {
      if (key === "parent") continue;
      if (Array.isArray(child)) {
        child.forEach((item, index) => {
          ancestors.push({ node: current, key, index });
          visit(item);
          ancestors.pop();
        });
      } else {
        ancestors.push({ node: current, key, index: undefined });
        visit(child);
        ancestors.pop();
      }
    }
  };
  visit(parsed.program);
}

/** The string and template literal text in `code` that reads as prose, as the rewrite sees it. */
export function proseLiterals(code: string, filename: string): ReadonlyArray<string> {
  const literals: string[] = [];
  forEachProseLiteral(code, filename, (_start, _end, raw) => void literals.push(raw));
  return literals;
}

/**
 * Applies `toFideAgentText` to the string and template literals in TypeScript `code` that read as
 * text. Returns `undefined` when nothing changes.
 */
export function rewriteAgentTextLiterals(
  code: string,
  filename: string,
): { readonly code: string; readonly count: number } | undefined {
  if (!/T3|t3[-_`]|t3 /.test(code)) return undefined;
  const replacements: Replacement[] = [];
  forEachProseLiteral(code, filename, (start, end, raw) => {
    const text = toFideAgentText(raw);
    if (text !== raw) replacements.push({ start, end, text });
  });
  if (replacements.length === 0) return undefined;
  replacements.sort((a, b) => b.start - a.start);
  let result = code;
  for (const { start, end, text } of replacements) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  return { code: result, count: replacements.length };
}

/** Bundler plugin: agents see Fide wording without upstream files being edited. */
export function fideAgentTextPlugin() {
  return {
    name: "fide:agent-text",
    transform(code: string, id: string) {
      if (!isUpstreamAgentTextModule(id)) return undefined;
      const rewritten = rewriteAgentTextLiterals(code, id);
      return rewritten === undefined ? undefined : { code: rewritten.code, map: null };
    },
  };
}
