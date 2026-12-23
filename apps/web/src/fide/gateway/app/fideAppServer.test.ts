import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import type { GatewayMcpConnection, GatewayToolScope } from "../gatewaySchemas";
import { connectionServerName } from "../manageProjects.logic";
import { findFideAppServer } from "./fideAppServer";

const url = "https://gateway.test/mcp";
const projectId = ProjectId.make("a");
const name = connectionServerName("workspace", "small");
const server = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
const connection = (tools: GatewayToolScope, app = "fide-app"): GatewayMcpConnection => ({
  id: "small",
  name: "App builder",
  policy: { apps: [{ app, runsAs: [{ kind: "app" }], tools }] },
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  url,
});
const find = (connections: readonly GatewayMcpConnection[], project = projectId, enabled = true) =>
  findFideAppServer({
    workspacePublicId: "workspace",
    url,
    settings: {
      mcpServers: {},
      projectSettingsOverrides: {
        [projectId]: { mcpServers: { [name]: { ...server, enabled } } },
      },
    },
    projectId: project,
    connections,
    apps: [
      { id: "fide-app", copiedFrom: { name: "executor", reference: "r", commit: null } },
      { id: "other", copiedFrom: null },
    ],
  });

it("finds a server on for the project that includes every Fide app tool", () => {
  expect(find([connection({ kind: "all" })])?.label).toBe("App builder");
});

it("ignores servers that can't deploy or aren't on for the project", () => {
  expect(find([connection({ kind: "readOnly" })])).toBeNull();
  expect(find([connection({ kind: "all" }, "other")])).toBeNull();
  expect(find([connection({ kind: "all" })], ProjectId.make("b"))).toBeNull();
  expect(find([connection({ kind: "all" })], projectId, false)).toBeNull();
});
