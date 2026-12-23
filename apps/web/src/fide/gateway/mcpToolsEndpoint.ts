import type { McpServerTransport } from "@t3tools/contracts/agentTools";
import { maskSecrets } from "./maskSecrets";

export interface McpToolsEndpoint {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

const PRIVATE_NAME = /\.(local|localhost|internal|lan|home\.arpa)$/;

function isPublicUrl(url: string) {
  if (url.includes("${") || !URL.canParse(url)) return false;
  const { protocol, hostname, username, password } = new URL(url);
  if (protocol !== "https:" || username || password) return false;
  const address = hostname.startsWith("[") || /^[\d.]+$/.test(hostname);
  return !address && hostname.includes(".") && !PRIVATE_NAME.test(hostname);
}

/**
 * The address the gateway could turn into an app, or null. `mcp-remote` only relays to the address
 * it is given. App source keeps the address, so one holding a secret is left out.
 */
export function mcpAppUrl(transport: McpServerTransport | undefined): string | null {
  if (!transport) return null;
  let url: string | undefined;
  if (transport.type === "http") url = transport.url;
  else {
    const remote = transport.args.findIndex((arg) => /^mcp-remote(@[\w.-]+)?$/.test(arg));
    if (remote >= 0) url = transport.args.slice(remote + 1).find((arg) => URL.canParse(arg));
  }
  return url !== undefined && isPublicUrl(url) && maskSecrets(url) === url ? url : null;
}

/**
 * Where the browser can list a server's tools itself, or null. A private address could reach a
 * different machine than the environment's, and `${NAME}` or hidden values exist only there.
 */
export function mcpToolsEndpoint(
  transport: McpServerTransport | undefined,
): McpToolsEndpoint | null {
  if (transport?.type !== "http" || transport.oauth || !isPublicUrl(transport.url)) return null;
  if (transport.headers.some((h) => h.sensitive || !h.value || h.value.includes("${"))) return null;
  return {
    url: transport.url,
    headers: Object.fromEntries(transport.headers.map(({ name, value }) => [name, value])),
  };
}
