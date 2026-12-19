import { describe, expect, it } from "vite-plus/test";

import {
  buildAppRunTargetOptions,
  buildConnectionAppsPayload,
  connectionToDraft,
  createDefaultAppDraft,
  formatToolModeLabel,
  formatToolScopeSummary,
  summarizeConnectionApps,
  validateConnectionDraft,
} from "./gatewayConnections.logic";
import type {
  GatewayMcpConnection,
  GatewayResourceAccount,
  GatewayResourceApp,
} from "./gatewaySchemas";

function makeAccount(id: string, provider: string, label: string): GatewayResourceAccount {
  return {
    account: {
      id,
      provider,
      method: "oauth2",
      label,
      description: null,
      owner: "user_1",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    provider: {
      id: provider,
      definition: {
        name: provider === "github" ? "GitHub" : provider,
        auth: { oauth2: { type: "oauth2" } },
      },
    },
  };
}

function makeApp(
  id: string,
  name: string,
  overrides: Partial<GatewayResourceApp> = {},
): GatewayResourceApp {
  return {
    app: {
      id,
      slug: id,
      code: "export default {}",
      repository: null,
      owner: "org_1",
      name,
      activeVersion: "1",
      copiedFrom: null,
      requirements: { accounts: {} },
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    access: {
      app: id,
      creator: "user_1",
      audience: { kind: "everyone" },
      revision: "rev_1",
      canManage: true,
      canUse: true,
    },
    linkedAccounts: [],
    appLinks: [],
    ...overrides,
  };
}

describe("gatewayConnections.logic", () => {
  it("derives app-only target for apps with no user-scoped requirements", () => {
    const app = makeApp("app_gh", "GitHub", {
      appLinks: [
        { requirement: "default", account: "acc_shared", provider: "github", label: "Team Bot" },
      ],
    });
    const options = buildAppRunTargetOptions(app, [makeAccount("acc_1", "github", "My GitHub")]);
    expect(options.allowAppTarget).toBe(true);
    expect(options.requiresPersonalAccount).toBe(false);
    expect(options.appTargetLabel).toBe("App account (Team Bot)");
    expect(options.personalAccounts).toEqual([]);

    const draft = createDefaultAppDraft(app, []);
    expect(draft.runsAs).toEqual([{ kind: "app" }]);
  });

  it("derives personal account choices sorted with linked accounts first for user-scoped apps", () => {
    const app = makeApp("app_gh", "GitHub", {
      app: {
        ...makeApp("app_gh", "GitHub").app,
        requirements: {
          accounts: {
            github: {
              scope: "user",
              provider: "github",
              definition: { name: "GitHub", auth: { oauth2: { type: "oauth2" } } },
              cardinality: "one",
            },
          },
        },
      },
      linkedAccounts: ["acc_2"],
    });
    const accounts = [
      makeAccount("acc_1", "github", "Alpha"),
      makeAccount("acc_2", "github", "Zeta"),
      makeAccount("acc_other", "linear", "Linear"),
    ];

    const options = buildAppRunTargetOptions(app, accounts);
    expect(options.allowAppTarget).toBe(false);
    expect(options.requiresPersonalAccount).toBe(true);
    expect(options.personalAccounts.map((a) => a.id)).toEqual(["acc_2", "acc_1"]);

    const draft = createDefaultAppDraft(app, accounts);
    expect(draft.runsAs).toEqual([{ kind: "account", id: "acc_2" }]);
  });

  it("validates name, apps, run targets, and selected tool scopes", () => {
    const userApp = makeApp("app_gh", "GitHub", {
      app: {
        ...makeApp("app_gh", "GitHub").app,
        requirements: {
          accounts: {
            github: {
              scope: "user",
              provider: "github",
              definition: { name: "GitHub", auth: { oauth2: { type: "oauth2" } } },
              cardinality: "one",
            },
          },
        },
      },
    });
    const usableAppsById = new Map([[userApp.app.id, userApp]]);
    const accounts = [makeAccount("acc_1", "github", "Personal GitHub")];

    const missingAccount = validateConnectionDraft(
      {
        name: "Read-only GitHub",
        toolMode: "all-tools",
        apps: [{ appId: "app_gh", runsAs: [], tools: { kind: "readOnly" } }],
      },
      usableAppsById,
      [],
    );
    expect(missingAccount.valid).toBe(false);
    expect(missingAccount.appIssues.get("app_gh")).toContain("GitHub");

    const emptySelectedTools = validateConnectionDraft(
      {
        name: "Read-only GitHub",
        toolMode: "all-tools",
        apps: [
          {
            appId: "app_gh",
            runsAs: [{ kind: "account", id: "acc_1" }],
            tools: { kind: "selected", names: [] },
          },
        ],
      },
      usableAppsById,
      accounts,
    );
    expect(emptySelectedTools.valid).toBe(false);
    expect(emptySelectedTools.appIssues.get("app_gh")).toBe("Choose at least one tool.");

    const valid = validateConnectionDraft(
      {
        name: "Read-only GitHub",
        toolMode: "all-tools",
        apps: [
          {
            appId: "app_gh",
            runsAs: [{ kind: "account", id: "acc_1" }],
            tools: { kind: "selected", names: ["list_repos"] },
          },
        ],
      },
      usableAppsById,
      accounts,
    );
    expect(valid.valid).toBe(true);
    expect(valid.appIssues.size).toBe(0);
  });

  it("preserves existing events when round-tripping an edited connection", () => {
    const connection: GatewayMcpConnection = {
      id: "conn_1",
      name: "GitHub Reader",
      toolMode: "all-tools",
      policy: {
        apps: [
          {
            app: "app_gh",
            runsAs: [{ kind: "app" }],
            tools: { kind: "readOnly" },
            events: { kind: "selected", names: ["push"] },
          },
        ],
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      url: "https://gateway.fide.work/mcp?connection=conn_1",
    };

    const draft = connectionToDraft(connection);
    const payload = buildConnectionAppsPayload(draft.apps);
    expect(payload).toEqual(connection.policy.apps);
    expect(formatToolModeLabel(connection.toolMode)).toBe("All tools");
    expect(formatToolScopeSummary({ kind: "selected", names: ["a", "b"] })).toBe("2 tools");
    expect(
      summarizeConnectionApps(connection, new Map([["app_gh", makeApp("app_gh", "GitHub")]])),
    ).toBe("GitHub (Read-only tools)");
  });
});
