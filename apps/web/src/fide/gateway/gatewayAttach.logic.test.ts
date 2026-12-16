import { describe, expect, it } from "vite-plus/test";
import {
  buildWorkspaceConnectionMcpConfig,
  deriveWorkspaceConnectionServerName,
  evaluateAttachEligibility,
  evaluateSharedEnvironmentEligibility,
  fullAccessTarget,
  partitionConnectionsForEnvironment,
} from "./gatewayAttach.logic";
import type { GatewayMcpConnection, GatewayResourceApp } from "./gatewaySchemas";

function makeResourceApp(
  id: string,
  name: string,
  audience: GatewayResourceApp["access"]["audience"],
): GatewayResourceApp {
  return {
    app: {
      id,
      slug: id,
      code: "",
      repository: null,
      owner: "organization:ws_1",
      name,
      activeVersion: "v1",
      copiedFrom: null,
      requirements: { accounts: {} },
      createdAt: "2026-12-15T00:00:00Z",
    },
    access: {
      app: id,
      creator: "user_1",
      audience,
      revision: "rev_1",
      canManage: true,
      canUse: true,
    },
    linkedAccounts: [],
    appLinks: [],
  };
}

function makeConnection(
  id: string,
  name: string,
  apps: GatewayMcpConnection["policy"]["apps"],
): GatewayMcpConnection {
  return {
    id,
    name,
    policy: { apps },
    toolMode: "optimized",
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
    url: `https://gateway.fide.work/mcp?connection=${id}`,
  };
}

describe("gatewayAttach.logic", () => {
  const everyoneApp = makeResourceApp("app_gh", "GitHub", { kind: "everyone" });
  const privateApp = makeResourceApp("app_priv", "Private Notes", { kind: "private" });
  const groupApp = makeResourceApp("app_grp", "Eng Linear", {
    kind: "groups",
    groups: ["grp_eng"],
  });
  const resourceApps = [everyoneApp, privateApp, groupApp];

  const eligibleShared = makeConnection("mc_ok", "GitHub Read-only", [
    { app: "app_gh", runsAs: [{ kind: "app" }], tools: { kind: "readOnly" } },
  ]);
  const personalAccountConn = makeConnection("mc_personal", "My GitHub", [
    {
      app: "app_gh",
      runsAs: [{ kind: "account", id: "acc_user_1" }],
      tools: { kind: "all" },
    },
  ]);
  const privateAppConn = makeConnection("mc_priv", "Notes", [
    { app: "app_priv", runsAs: [{ kind: "app" }], tools: { kind: "all" } },
  ]);
  const groupAppConn = makeConnection("mc_grp", "Eng Tools", [
    { app: "app_grp", runsAs: [{ kind: "app" }], tools: { kind: "all" } },
  ]);
  const mixedConn = makeConnection("mc_mixed", "Mixed", [
    { app: "app_gh", runsAs: [{ kind: "app" }], tools: { kind: "all" } },
    { app: "app_priv", runsAs: [{ kind: "app" }], tools: { kind: "all" } },
  ]);
  const missingAppConn = makeConnection("mc_missing", "Removed App", [
    { app: "app_deleted", runsAs: [{ kind: "app" }], tools: { kind: "all" } },
  ]);
  const emptyConn = makeConnection("mc_empty", "Empty", []);

  const allConnections = [
    eligibleShared,
    personalAccountConn,
    privateAppConn,
    groupAppConn,
    mixedConn,
    missingAppConn,
    emptyConn,
  ];

  it("allows every connection on a Personal environment", () => {
    const result = partitionConnectionsForEnvironment(allConnections, resourceApps, false);
    expect(result.eligible).toHaveLength(allConnections.length);
    expect(result.excluded).toHaveLength(0);
  });

  it("offers only Everyone + app-linked/credential-free connections on a Shared environment", () => {
    const result = partitionConnectionsForEnvironment(allConnections, resourceApps, true);
    expect(result.eligible.map((c) => c.id)).toEqual(["mc_ok"]);
    expect(result.excluded.map((entry) => entry.connection.id)).toEqual([
      "mc_personal",
      "mc_priv",
      "mc_grp",
      "mc_mixed",
      "mc_missing",
      "mc_empty",
    ]);
    expect(result.excluded.find((e) => e.connection.id === "mc_personal")?.reason).toMatch(
      /personal account/i,
    );
    expect(result.excluded.find((e) => e.connection.id === "mc_priv")?.reason).toMatch(/Only you/i);
    expect(result.excluded.find((e) => e.connection.id === "mc_grp")?.reason).toMatch(/groups/i);
  });

  it("rejects Everyone apps with declared user-scoped requirements on Shared environments even with runsAs app", () => {
    const userDeclaredApp: GatewayResourceApp = {
      ...everyoneApp,
      app: {
        ...everyoneApp.app,
        accounts: {
          declared: [
            {
              name: "default",
              scope: "user",
              provider: "github",
              definition: { name: "GitHub", auth: {} },
              profile: false,
            },
          ],
          url: "/org/acme/apps/github?view=accounts",
        },
      },
    };
    const conn = makeConnection("mc_declared_user", "GitHub Declared User", [
      { app: userDeclaredApp.app.id, runsAs: [{ kind: "app" }], tools: { kind: "all" } },
    ]);

    expect(
      evaluateSharedEnvironmentEligibility(
        conn,
        new Map([[userDeclaredApp.app.id, userDeclaredApp]]),
      ),
    ).toEqual({
      eligible: false,
      reason: "GitHub uses a personal account.",
    });
  });

  it("derives collision-free MCP server names and avoids reserved names", () => {
    expect(
      deriveWorkspaceConnectionServerName(
        { id: "mc_1", name: "GitHub Read-Only!" },
        new Set(["linear"]),
      ),
    ).toBe("github-read-only");

    expect(
      deriveWorkspaceConnectionServerName(
        { id: "mc_1", name: "GitHub" },
        new Set(["github", "github-2"]),
      ),
    ).toBe("github-3");

    expect(deriveWorkspaceConnectionServerName({ id: "mc_2", name: "Fide" }, new Set())).toBe(
      "fide-2",
    );

    expect(deriveWorkspaceConnectionServerName({ id: "mc_3", name: "   " }, new Set())).toBe(
      "mc-3",
    );
  });

  it("builds an enabled HTTP MCP server config pointing to the connection URL", () => {
    expect(
      buildWorkspaceConnectionMcpConfig("https://gateway.fide.work/mcp?connection=mc_1"),
    ).toEqual({
      enabled: true,
      transport: {
        type: "http",
        url: "https://gateway.fide.work/mcp?connection=mc_1",
        headers: [],
      },
    });
  });

  describe("evaluateAttachEligibility", () => {
    const byId = new Map(resourceApps.map((entry) => [entry.app.id, entry] as const));
    const full = fullAccessTarget("https://gateway-dev.fide.work");

    it("derives Full access from the proxy's gateway origin", () => {
      expect(full).toEqual({ kind: "full", url: "https://gateway-dev.fide.work/mcp" });
    });

    it("allows anything on a Personal environment", () => {
      expect(evaluateAttachEligibility(full, byId, false)).toEqual({ eligible: true });
      expect(
        evaluateAttachEligibility({ kind: "scoped", connection: personalAccountConn }, byId, false),
      ).toEqual({ eligible: true });
    });

    it("never attaches Full access to a Shared environment", () => {
      expect(evaluateAttachEligibility(full, byId, true).eligible).toBe(false);
    });

    it("rechecks a scoped connection against the latest app access", () => {
      const scoped = { kind: "scoped", connection: eligibleShared } as const;
      expect(evaluateAttachEligibility(scoped, byId, true)).toEqual({ eligible: true });
      const narrowed = new Map(byId).set(
        "app_gh",
        makeResourceApp("app_gh", "GitHub", { kind: "private" }),
      );
      expect(evaluateAttachEligibility(scoped, narrowed, true).eligible).toBe(false);
    });
  });
});
