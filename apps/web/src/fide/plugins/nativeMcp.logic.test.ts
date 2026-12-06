import type { FideNativeMcpConfigIssue, FideNativeMcpServer } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  nativeMcpActions,
  nativeMcpProviderLabel,
  nativeMcpScopeLabel,
  nativeMcpTransferNotes,
  sortNativeMcpIssues,
  sortNativeMcpServers,
} from "./nativeMcp.logic";

const server = (overrides: Partial<FideNativeMcpServer>): FideNativeMcpServer => ({
  id: "id",
  provider: "claude",
  name: "server",
  scope: "user",
  filePath: "/home/me/.claude.json",
  format: "json",
  keyPath: ["mcpServers", "server"],
  transportType: "stdio",
  summary: "npx server",
  hasSecrets: false,
  fingerprint: "abc",
  ...overrides,
});

it("names every native provider and scope", () => {
  expect(
    (["claude", "codex", "opencode", "cursor", "kiro", "pi", "antigravity"] as const).map(
      nativeMcpProviderLabel,
    ),
  ).toEqual(["Claude", "Codex", "OpenCode", "Cursor", "Kiro", "Pi", "Antigravity"]);
  expect(nativeMcpScopeLabel("project")).toBe("Project");
  expect(nativeMcpScopeLabel("user")).toBe("User");
});

it("lists project entries first, then by name, provider, and file", () => {
  const sorted = sortNativeMcpServers([
    server({ id: "1", name: "github", provider: "codex", scope: "user" }),
    server({ id: "2", name: "Zed", scope: "project" }),
    server({ id: "3", name: "github", provider: "claude", scope: "user", filePath: "/b" }),
    server({ id: "4", name: "github", provider: "claude", scope: "user", filePath: "/a" }),
    server({ id: "5", name: "alpha", scope: "project" }),
  ]);
  expect(sorted.map((entry) => entry.id)).toEqual(["5", "2", "4", "3", "1"]);
});

it("orders config issues by provider, then file", () => {
  const issues: FideNativeMcpConfigIssue[] = [
    { provider: "opencode", filePath: "/a", message: "bad" },
    { provider: "codex", filePath: "/z", message: "bad" },
    { provider: "codex", filePath: "/b", message: "bad" },
  ];
  expect(sortNativeMcpIssues(issues).map((issue) => `${issue.provider}${issue.filePath}`)).toEqual([
    "codex/b",
    "codex/z",
    "opencode/a",
  ]);
});

it("offers only the actions the server would authorize", () => {
  expect(
    nativeMcpActions({ providersManage: true, settingsWrite: true, filesystemWrite: false }),
  ).toEqual({ inspect: true, copy: true, move: false, remove: false });
  expect(
    nativeMcpActions({ providersManage: false, settingsWrite: true, filesystemWrite: true }),
  ).toEqual({ inspect: false, copy: false, move: false, remove: true });
  expect(
    nativeMcpActions({ providersManage: true, settingsWrite: true, filesystemWrite: true }),
  ).toEqual({ inspect: true, copy: true, move: true, remove: true });
});

it("explains secrets and the provider edit only when they apply", () => {
  expect(nativeMcpTransferNotes(server({}), false)).toEqual([]);
  expect(nativeMcpTransferNotes(server({ hasSecrets: true, filePath: "/x.json" }), true)).toEqual([
    "Environment variables and HTTP headers will be stored in this environment's secret store.",
    "Saves to Fide first, then removes this entry from /x.json (keeping a .bak backup).",
  ]);
});
