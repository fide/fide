/** The name agents see for the MCP server that T3 Code registers as `t3-code`. */
export const FIDE_MCP_SERVER_NAME = "fide";

const UPSTREAM_TOOL_PREFIX = "t3_";
const FIDE_TOOL_PREFIX = "fide_";

/** `t3_thread_read` becomes `fide_thread_read`; tools without the prefix keep their names. */
export function toFideToolName(name: string): string {
  return name.startsWith(UPSTREAM_TOOL_PREFIX)
    ? `${FIDE_TOOL_PREFIX}${name.slice(UPSTREAM_TOOL_PREFIX.length)}`
    : name;
}

export function toUpstreamToolName(name: string): string {
  return name.startsWith(FIDE_TOOL_PREFIX)
    ? `${UPSTREAM_TOOL_PREFIX}${name.slice(FIDE_TOOL_PREFIX.length)}`
    : name;
}

/** Names the registered upstream tool exposed under its `fide_*` name. */
export function isUpstreamToolName(name: string): boolean {
  return name.startsWith(UPSTREAM_TOOL_PREFIX);
}

/** Whether `name` is an MCP server name that agents see (`fide`) or that stock T3 Code uses. */
export function isFideOrT3McpServer(name: string): boolean {
  return /^(?:t3[-_ ]?code|fide)$/i.test(name);
}

/**
 * Rewrites Fide's server and tool names in a tool label back to upstream's (`mcp__fide__fide_x`
 * becomes `mcp__t3-code__t3_x`), so upstream's matchers, which only know `t3-code` and `t3_*`,
 * recognize labels from Fide's agents. Use it only on text a matcher reads, never on a name that is
 * shown or stored, because it would also rename another server's `fide_*` tool.
 */
export function toUpstreamToolLabel(label: string): string {
  return label
    .replace(/(?<=editor_)fide(?=_[0-9a-f]{8}(?![0-9a-f]))/g, "t3_code")
    .replace(
      /(?<![A-Za-z0-9])fide(?=-|__|[.:/·]|\s*·| MCP Server)|(?<=mcp[-_]{1,2}|@)fide(?=[-_.:/ ])|(?<=[-_.])fide$/gi,
      "t3-code",
    )
    .replace(/(?<![A-Za-z0-9])fide_(?=[A-Za-z])/g, "t3_");
}

/** Rewrites the server name in the source of an extension that a provider runs, which no build step reaches. */
export function toFideExtensionSource(source: string): string {
  return source.replaceAll("t3-code", FIDE_MCP_SERVER_NAME);
}
