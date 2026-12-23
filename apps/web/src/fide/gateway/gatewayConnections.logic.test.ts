import { describe, expect, it } from "vite-plus/test";

import {
  buildAppRunTargetOptions,
  buildConnectionAppsPayload,
  connectionToDraft,
  connectionAccountLabel,
  createDefaultAppDraft,
  enabledToolNames,
  filterConnectionTools,
  changeToolSelection,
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
  it("distinguishes apps that need no account", () => {
    const options = buildAppRunTargetOptions(makeApp("draw", "Excalidraw"), []);
    expect(connectionAccountLabel(options, [{ kind: "app" }])).toBe("No account needed");
  });

  it("derives app-only target for apps with no user-scoped requirements", () => {
    const app = makeApp("app_gh", "GitHub", {
      appLinks: [
        { requirement: "default", account: "acc_shared", provider: "github", label: "Team Bot" },
      ],
    });
    const options = buildAppRunTargetOptions(app, [makeAccount("acc_1", "github", "My GitHub")]);
    expect(options.allowAppTarget).toBe(true);
    expect(options.requiresPersonalAccount).toBe(false);
    expect(connectionAccountLabel(options)).toBe("Team Bot");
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
    expect(connectionAccountLabel(options)).toBe("2 account options");
    expect(connectionAccountLabel(options, [{ kind: "account", id: "acc_1" }])).toBe("Alpha");
    expect(connectionAccountLabel(options, [{ kind: "account", id: "missing" }])).toBe(
      "Account unavailable",
    );
    expect(connectionAccountLabel(buildAppRunTargetOptions(app, []))).toBe("No connected accounts");
    expect(options.requiresPersonalAccount).toBe(true);
    expect(options.personalAccounts.map((a) => a.id)).toEqual(["acc_2", "acc_1"]);

    const draft = createDefaultAppDraft(app, accounts);
    expect(draft.runsAs).toEqual([{ kind: "account", id: "acc_2" }]);
  });

  it("allows running on the shared account when personal accounts are optional and shared requirements are linked", () => {
    const deskDefinition = { name: "Desk", auth: { oauth2: { type: "oauth2" as const } } };
    const sharedAndOptionalPersonal = makeApp("app_desk", "Desk", {
      app: {
        ...makeApp("app_desk", "Desk").app,
        requirements: {
          accounts: {
            workspace: {
              scope: "app",
              provider: "desk",
              definition: deskDefinition,
              cardinality: "one",
            },
            optionalShared: {
              provider: "slack",
              definition: { name: "Slack", auth: { oauth2: { type: "oauth2" } } },
              cardinality: "many",
            },
            service: {
              scope: "user",
              provider: "desk",
              definition: deskDefinition,
              cardinality: "many",
            },
          },
        },
      },
      appLinks: [
        { requirement: "workspace", account: "acc_shared", provider: "desk", label: "Team Desk" },
      ],
    });

    const noPersonalOptions = buildAppRunTargetOptions(sharedAndOptionalPersonal, []);
    expect(noPersonalOptions.allowAppTarget).toBe(true);
    expect(noPersonalOptions.requiresPersonalAccount).toBe(false);
    expect(noPersonalOptions.personalAccounts).toEqual([]);
    expect(connectionAccountLabel(noPersonalOptions, [{ kind: "app" }])).toBe("Team Desk");
    expect(createDefaultAppDraft(sharedAndOptionalPersonal, []).runsAs).toEqual([{ kind: "app" }]);

    // The owner of the shared account should not see it duplicated as a personal choice unless personally linked.
    const sharedAccountOwned = makeAccount("acc_shared", "desk", "Team Desk");
    const ownerOptions = buildAppRunTargetOptions(sharedAndOptionalPersonal, [sharedAccountOwned]);
    expect(ownerOptions.allowAppTarget).toBe(true);
    expect(ownerOptions.personalAccounts).toEqual([]);
    expect(createDefaultAppDraft(sharedAndOptionalPersonal, [sharedAccountOwned]).runsAs).toEqual([
      { kind: "app" },
    ]);

    const alsoPersonallyLinked = buildAppRunTargetOptions(
      { ...sharedAndOptionalPersonal, linkedAccounts: ["acc_shared"] },
      [sharedAccountOwned],
    );
    expect(alsoPersonallyLinked.personalAccounts.map((account) => account.id)).toEqual([
      "acc_shared",
    ]);

    // When a personal account exists, both choices are offered and the personal account is selected by default.
    const personalAccount = makeAccount("acc_personal", "desk", "My Desk");
    const bothOptions = buildAppRunTargetOptions(sharedAndOptionalPersonal, [
      sharedAccountOwned,
      personalAccount,
    ]);
    expect(bothOptions.allowAppTarget).toBe(true);
    expect(bothOptions.personalAccounts.map((account) => account.id)).toEqual(["acc_personal"]);
    expect(connectionAccountLabel(bothOptions)).toBe("2 account options");
    expect(
      createDefaultAppDraft(sharedAndOptionalPersonal, [sharedAccountOwned, personalAccount])
        .runsAs,
    ).toEqual([{ kind: "account", id: "acc_personal" }]);

    // Existing connections running on the shared account validate cleanly.
    const usableAppsById = new Map([[sharedAndOptionalPersonal.app.id, sharedAndOptionalPersonal]]);
    expect(
      validateConnectionDraft(
        {
          name: "Shared Desk",
          toolMode: "optimized",
          apps: [{ appId: "app_desk", runsAs: [{ kind: "app" }], tools: { kind: "all" } }],
        },
        usableAppsById,
        [sharedAccountOwned, personalAccount],
      ).valid,
    ).toBe(true);
  });

  it("blocks shared-only execution when required personal or shared accounts are missing", () => {
    const deskDefinition = { name: "Desk", auth: { oauth2: { type: "oauth2" as const } } };
    const unlinkedSharedOptionalPersonal = makeApp("app_unlinked", "Desk", {
      app: {
        ...makeApp("app_unlinked", "Desk").app,
        requirements: {
          accounts: {
            workspace: {
              scope: "app",
              provider: "desk",
              definition: deskDefinition,
              cardinality: "one",
            },
            service: {
              scope: "user",
              provider: "desk",
              definition: deskDefinition,
              cardinality: "many",
            },
          },
        },
      },
      appLinks: [],
    });

    const unlinkedOptions = buildAppRunTargetOptions(unlinkedSharedOptionalPersonal, []);
    expect(unlinkedOptions.allowAppTarget).toBe(false);
    expect(unlinkedOptions.requiresPersonalAccount).toBe(true);
    expect(createDefaultAppDraft(unlinkedSharedOptionalPersonal, []).runsAs).toEqual([]);
    const unlinkedValidation = validateConnectionDraft(
      {
        name: "Stale Shared",
        toolMode: "optimized",
        apps: [{ appId: "app_unlinked", runsAs: [{ kind: "app" }], tools: { kind: "all" } }],
      },
      new Map([[unlinkedSharedOptionalPersonal.app.id, unlinkedSharedOptionalPersonal]]),
      [],
    );
    expect(unlinkedValidation.valid).toBe(false);
    expect(unlinkedValidation.appIssues.get("app_unlinked")).toContain("no longer available");

    const requiredPersonalWithShared = makeApp("app_req", "Desk Required", {
      app: {
        ...makeApp("app_req", "Desk Required").app,
        requirements: {
          accounts: {
            workspace: {
              scope: "app",
              provider: "desk",
              definition: deskDefinition,
              cardinality: "one",
            },
            service: {
              scope: "user",
              provider: "desk",
              definition: deskDefinition,
              cardinality: "one",
            },
          },
        },
      },
      appLinks: [
        { requirement: "workspace", account: "acc_shared", provider: "desk", label: "Team Desk" },
      ],
    });
    const requiredOptions = buildAppRunTargetOptions(requiredPersonalWithShared, []);
    expect(requiredOptions.allowAppTarget).toBe(false);
    expect(requiredOptions.requiresPersonalAccount).toBe(true);
    expect(requiredOptions.missingProviderNames).toEqual(["Desk"]);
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
    expect(draft.toolMode).toBe("all-tools");
    expect(formatToolScopeSummary({ kind: "selected", names: ["a", "b"] })).toBe("2 tools");
    expect(
      summarizeConnectionApps(connection, new Map([["app_gh", makeApp("app_gh", "GitHub")]])),
    ).toBe("GitHub (Read-only tools)");
  });
});

describe("connection tool selection", () => {
  const base = { app: "calendar", version: "1", description: "Events" };
  const items = [
    { ...base, name: "list", readOnly: true },
    { ...base, name: "create", readOnly: false },
    { ...base, name: "unknown" },
  ];
  it("combines search and tool filters without changing catalog or selection counts", () => {
    const enabled = new Set(["create", "missing"]);
    const filtered = filterConnectionTools(items, enabled, "Write", " CRE ");
    expect(filtered.tools).toEqual([items[1]]);
    expect(filtered.counts).toEqual({ All: 3, Read: 1, Write: 2, Selected: 1 });
    expect(filterConnectionTools(items, enabled, "Read", "events").tools).toEqual([items[0]]);
    expect(filterConnectionTools(items, enabled, "Selected", "").tools).toEqual([items[1]]);
    expect(filterConnectionTools(items, enabled, "All", "unknown").tools).toEqual([items[2]]);
  });
  it("freezes all current tools except the one turned off", () => {
    const enabled = enabledToolNames(items, { kind: "all" });
    const scope = changeToolSelection(enabled, "create", false);
    expect(scope).toEqual({ kind: "selected", names: ["list", "unknown"] });
    expect(enabled.has("create")).toBe(true);
    expect(enabledToolNames([...items, { ...base, name: "future" }], scope).has("future")).toBe(
      false,
    );
  });
  it("only adds the requested tool to a read-only selection", () => {
    const enabled = enabledToolNames(items, { kind: "readOnly" });
    expect(changeToolSelection(enabled, "create", true)).toEqual({
      kind: "selected",
      names: ["list", "create"],
    });
    expect(changeToolSelection(enabled, "list", false)).toEqual({ kind: "selected", names: [] });
  });
  it("preserves selections outside the visible catalog", () => {
    const enabled = enabledToolNames(items, { kind: "selected", names: ["missing", "list"] });
    expect(changeToolSelection(enabled, "list", false)).toEqual({
      kind: "selected",
      names: ["missing"],
    });
  });
});
