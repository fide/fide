import { expect, it } from "vite-plus/test";
import { maskSecrets } from "./maskSecrets";

it.each([
  [
    "npx -y mcp-remote@latest https://mcp.example.com/mcp --header Authorization: Bearer abc123",
    "npx -y mcp-remote@latest https://mcp.example.com/mcp --header Authorization: Bearer ••••••••",
  ],
  ["mcp --header X-Team: hidden --verbose", "mcp --header X-Team: •••••••• --verbose"],
  ["mcp --header Authorization:hidden", "mcp --header Authorization:••••••••"],
  ["mcp --api-key hidden --port 80", "mcp --api-key •••••••• --port 80"],
  ["mcp --token=hidden", "mcp --token=••••••••"],
  ["env API_KEY=hidden mcp", "env API_KEY=•••••••• mcp"],
  ["https://example.com/mcp?token=hidden&team=a", "https://example.com/mcp?token=••••••••&team=a"],
  ["https://user:hidden@example.com/mcp", "https://••••••••@example.com/mcp"],
  ["mcp phx_exampleexampleexample", "mcp ••••••••"],
  ["https://example.com/a1b2c3d4e5f6a7b8c9d0e1f2/mcp", "https://example.com/••••••••/mcp"],
])("hides the secret in %s", (text, masked) => {
  expect(maskSecrets(text)).toBe(masked);
});

it.each([
  "npx -y @modelcontextprotocol/server-filesystem /Users/me/projects/2026-12-17-notes",
  "https://auth.example.com:8443/mcp",
  "mcp --header Authorization: Bearer ${API_KEY}",
  "mcp --api-key ${API_KEY}",
  "mcp --no-auth --port 3000",
])("leaves %s alone", (text) => {
  expect(maskSecrets(text)).toBe(text);
});
