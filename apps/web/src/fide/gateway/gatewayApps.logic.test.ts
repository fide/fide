import { describe, expect, it } from "vite-plus/test";

import {
  canToggleAppAudience,
  deriveAppStatus,
  describeAppAudience,
  describeAppSource,
  filterCatalogEntries,
  listAppAccountRequirements,
  mergeResourceDirectories,
  parseSimpleAudienceValue,
  summarizeBoundAccounts,
  validateMcpImportInput,
} from "./gatewayApps.logic";
import type {
  GatewayApp,
  GatewayAppAccess,
  GatewayCatalogEntry,
  GatewayResourceAccount,
  GatewayResourceApp,
} from "./gatewaySchemas";

function makeApp(overrides: Partial<GatewayApp> = {}): GatewayApp {
  return {
    id: "app_1",
    slug: "github",
    code: "github",
    repository: null,
    owner: "org_1",
    name: "GitHub",
    activeVersion: "ver_1",
    copiedFrom: null,
    requirements: { accounts: {} },
    createdAt: "2026-12-15T00:00:00.000Z",
    ...overrides,
  };
}

function makeAccess(overrides: Partial<GatewayAppAccess> = {}): GatewayAppAccess {
  return {
    app: "app_1",
    creator: "user_1",
    audience: { kind: "private" },
    revision: "rev_1",
    canManage: true,
    canUse: true,
    ...overrides,
  };
}

describe("gatewayApps.logic", () => {
  it("keeps groups audience strictly read-only even when canManage is true", () => {
    const groupAccess = makeAccess({
      audience: { kind: "groups", groups: ["grp_eng"] },
      canManage: true,
      canUse: true,
    });
    expect(describeAppAudience(groupAccess.audience)).toEqual({
      kind: "groups",
      label: "Shared with groups",
      editable: false,
    });
    expect(canToggleAppAudience(groupAccess)).toBe(false);
    expect(parseSimpleAudienceValue("groups")).toBeNull();
  });

  it("allows toggling Only me and Everyone only when canManage is true", () => {
    const privateManaged = makeAccess({ audience: { kind: "private" }, canManage: true });
    const everyoneManaged = makeAccess({ audience: { kind: "everyone" }, canManage: true });
    const everyoneReadOnly = makeAccess({ audience: { kind: "everyone" }, canManage: false });

    expect(describeAppAudience(privateManaged.audience).label).toBe("Only me");
    expect(describeAppAudience(everyoneManaged.audience).label).toBe("Everyone");
    expect(canToggleAppAudience(privateManaged)).toBe(true);
    expect(canToggleAppAudience(everyoneManaged)).toBe(true);
    expect(canToggleAppAudience(everyoneReadOnly)).toBe(false);
    expect(parseSimpleAudienceValue("private")).toEqual({ kind: "private" });
    expect(parseSimpleAudienceValue("everyone")).toEqual({ kind: "everyone" });
  });

  it("derives active, inactive (activatable), and not-active statuses truthfully", () => {
    expect(deriveAppStatus(makeApp({ activeVersion: "v2" }))).toEqual({
      label: "Active",
      tone: "success",
      active: true,
      activatableVersion: null,
    });
    expect(deriveAppStatus(makeApp({ activeVersion: null, hostDeployment: "dep_9" }))).toEqual({
      label: "Inactive",
      tone: "warning",
      active: false,
      activatableVersion: "dep_9",
    });
    expect(deriveAppStatus(makeApp({ activeVersion: null }))).toEqual({
      label: "Not active",
      tone: "neutral",
      active: false,
      activatableVersion: null,
    });
  });

  it("summarizes bound app-level accounts and missing requirements", () => {
    const entry: GatewayResourceApp = {
      app: makeApp({
        requirements: {
          accounts: {
            bot: {
              scope: "app",
              provider: "github",
              definition: { name: "GitHub", auth: {} },
              cardinality: "one",
            },
          },
        },
      }),
      access: makeAccess(),
      linkedAccounts: ["acc_user"],
      appLinks: [{ requirement: "bot", account: "acc_bot", provider: "github", label: "CI Bot" }],
    };

    expect(summarizeBoundAccounts(entry)).toEqual({
      summary: "Bound: CI Bot (bot) · 1 personal account linked",
      hasAppScopeControls: true,
      missingAppRequirements: 0,
    });

    expect(summarizeBoundAccounts({ ...entry, appLinks: [], linkedAccounts: [] })).toEqual({
      summary: "No shared account bound",
      hasAppScopeControls: true,
      missingAppRequirements: 1,
    });
  });

  it("extracts requirements from accounts.declared for apps 2+ apps", () => {
    const app = makeApp({
      requirements: { accounts: {} },
      accounts: {
        declared: [
          {
            name: "bot",
            scope: "app",
            provider: "github",
            definition: { name: "GitHub", auth: {} },
            profile: true,
          },
          {
            name: "personal",
            scope: "user",
            provider: "linear",
            definition: { name: "Linear", auth: {} },
            profile: false,
          },
        ],
        url: "/org/acme/apps/app_1?view=accounts",
      },
    });

    expect(listAppAccountRequirements(app)).toEqual([
      {
        requirement: "bot",
        scope: "app",
        providerId: "github",
        providerName: "GitHub",
        cardinality: "one",
      },
      {
        requirement: "personal",
        scope: "user",
        providerId: "linear",
        providerName: "Linear",
        cardinality: "one",
      },
    ]);
  });

  it("describes catalog and declared-provider sources without misclassifying accounts.url", () => {
    expect(
      describeAppSource(
        makeApp({
          accounts: {
            declared: [
              {
                name: "default",
                scope: "user",
                provider: "linear",
                definition: { name: "Linear", auth: {} },
                profile: false,
              },
            ],
            url: "https://gateway.fide.work/org/acme/apps/linear?view=accounts",
          },
        }),
      ),
    ).toBe("Linear");
    expect(
      describeAppSource(
        makeApp({
          accounts: { declared: [], url: "https://mcp.linear.app/sse" },
        }),
      ),
    ).toBeNull();
    expect(
      describeAppSource(
        makeApp({
          name: "My GitHub",
          copiedFrom: { reference: "cat/github", name: "GitHub", commit: null },
        }),
      ),
    ).toBe("Catalog · GitHub");
  });

  it("merges available and managed resource directories without duplicates", () => {
    const usableApp: GatewayResourceApp = {
      app: makeApp({ id: "app_usable", name: "GitHub" }),
      access: makeAccess({ app: "app_usable", canManage: true, canUse: true }),
      linkedAccounts: ["acc_1"],
      appLinks: [],
    };
    const manageOnlyApp: GatewayResourceApp = {
      app: makeApp({ id: "app_private_other", name: "Private Notes" }),
      access: makeAccess({ app: "app_private_other", canManage: true, canUse: false }),
      linkedAccounts: [],
      appLinks: [],
    };
    const sharedAccount: GatewayResourceAccount = {
      account: {
        id: "acc_1",
        provider: "github",
        method: "oauth",
        label: "Personal",
        description: null,
        owner: "user_1",
        createdAt: "2026-12-15T00:00:00.000Z",
      },
      provider: { id: "github", definition: { name: "GitHub", auth: {} } },
    };
    const managedOnlyAccount: GatewayResourceAccount = {
      account: {
        id: "acc_2",
        provider: "linear",
        method: "oauth",
        label: "Bot",
        description: null,
        owner: "user_2",
        createdAt: "2026-12-15T00:00:00.000Z",
      },
      provider: { id: "linear", definition: { name: "Linear", auth: {} } },
    };

    const merged = mergeResourceDirectories(
      { pendingApp: false, apps: [usableApp], accounts: [sharedAccount] },
      {
        pendingApp: true,
        apps: [usableApp, manageOnlyApp],
        accounts: [sharedAccount, managedOnlyAccount],
      },
    );

    expect(merged.pendingApp).toBe(true);
    expect(merged.apps.map((entry) => entry.app.id)).toEqual(["app_usable", "app_private_other"]);
    expect(merged.accounts.map((entry) => entry.account.id)).toEqual(["acc_1", "acc_2"]);
  });

  it("filters catalog entries across name, description, category, and id", () => {
    const catalog: readonly GatewayCatalogEntry[] = [
      {
        id: "linear",
        package: "@exec/linear",
        name: "Linear",
        description: "Issue tracking for teams",
        category: "Project management",
        auth: [],
        icons: [],
      },
      {
        id: "github",
        package: "@exec/github",
        name: "GitHub",
        description: "Code hosting and PRs",
        category: "Developer tools",
        auth: [],
        icons: [],
      },
    ];

    expect(filterCatalogEntries(catalog, "tracking").map((item) => item.id)).toEqual(["linear"]);
    expect(filterCatalogEntries(catalog, "developer").map((item) => item.id)).toEqual(["github"]);
    expect(filterCatalogEntries(catalog, "").map((item) => item.id)).toEqual(["github", "linear"]);
  });

  it("validates remote MCP import name and URL", () => {
    expect(validateMcpImportInput({ name: "  ", url: "https://mcp.example.com" })).toEqual({
      ok: false,
      field: "name",
      message: "Enter a name for this app.",
    });
    expect(validateMcpImportInput({ name: "Linear", url: "ftp://mcp.example.com" })).toEqual({
      ok: false,
      field: "url",
      message: "MCP server URL must use https:// or http://.",
    });
    expect(validateMcpImportInput({ name: "Linear", url: "not a url" })).toEqual({
      ok: false,
      field: "url",
      message: "Enter a valid URL starting with https:// or http://.",
    });
    expect(
      validateMcpImportInput({ name: " Linear ", url: " https://mcp.linear.app/mcp " }),
    ).toEqual({
      ok: true,
      name: "Linear",
      url: "https://mcp.linear.app/mcp",
    });
  });
});
