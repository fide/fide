import type { McpHttpTransport } from "@t3tools/contracts/agentTools";
import { expect, it } from "vite-plus/test";
import { mcpAppUrl, mcpToolsEndpoint } from "./mcpToolsEndpoint";

const http = (url: string, extra: Partial<McpHttpTransport> = {}): McpHttpTransport => ({
  type: "http",
  url,
  headers: [],
  ...extra,
});
const header = (value: string, sensitive = false) => ({ name: "X-Key", value, sensitive });

it("lists tools directly from public HTTPS servers", () => {
  const url = "https://mcp.example.com/mcp";
  expect(mcpToolsEndpoint(http(url))).toEqual({ url, headers: {} });
  expect(mcpToolsEndpoint(http(url, { headers: [header("visible")] }))).toEqual({
    url,
    headers: { "X-Key": "visible" },
  });
});

it("skips commands and servers whose credentials the browser lacks", () => {
  const url = "https://mcp.example.com/mcp";
  expect(mcpToolsEndpoint(undefined)).toBeNull();
  expect(mcpToolsEndpoint({ type: "stdio", command: "npx", args: [], env: [] })).toBeNull();
  expect(mcpToolsEndpoint(http(url, { oauth: { clientId: "client" } }))).toBeNull();
  for (const hidden of [header("", true), header(""), header("${API_KEY}")])
    expect(mcpToolsEndpoint(http(url, { headers: [hidden] }))).toBeNull();
});

it.each([
  "http://mcp.example.com/mcp",
  "https://localhost:3000/mcp",
  "https://127.0.0.1/mcp",
  "https://192.168.1.5/mcp",
  "https://[::1]/mcp",
  "https://devbox/mcp",
  "https://devbox.local/mcp",
  "https://user:pass@mcp.example.com/mcp",
  "https://${HOST}.example.com/mcp",
  "not a url",
])("never contacts %s from the browser", (url) => {
  expect(mcpToolsEndpoint(http(url))).toBeNull();
});

it("finds the remote address an app can use, without its credentials", () => {
  const url = "https://mcp.example.com/mcp";
  const remote = (...args: string[]) =>
    mcpAppUrl({ type: "stdio", command: "npx", args: ["-y", ...args], env: [] });
  expect(mcpAppUrl(http(url, { headers: [header("", true)] }))).toBe(url);
  expect(remote("mcp-remote@latest", url, "--header", "Authorization: Bearer hidden")).toBe(url);
  expect(remote("@example/mcp-server", url)).toBeNull();
  expect(remote("mcp-remote", "http://localhost:3000/mcp")).toBeNull();
  expect(mcpAppUrl(http(url + "?token=hidden"))).toBeNull();
  expect(mcpAppUrl(undefined)).toBeNull();
});
