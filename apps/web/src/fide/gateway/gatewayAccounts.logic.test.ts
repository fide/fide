import { describe, expect, it } from "vite-plus/test";

import {
  accountListLabel,
  deriveAccountStatus,
  classifyGatewayAccounts,
  collectBlockedConnectTargets,
  collectConnectTargets,
} from "./gatewayAccounts.logic";
import type { GatewayResourceApp } from "./gatewaySchemas";

function makeResourceApp(
  id: string,
  name: string,
  scope: "user" | "app",
  access: { readonly canManage: boolean; readonly canUse: boolean },
): GatewayResourceApp {
  return {
    app: {
      id,
      slug: id,
      code: id,
      repository: null,
      owner: "org_1",
      name,
      activeVersion: "ver_1",
      copiedFrom: null,
      requirements: {
        accounts: {
          default: {
            scope,
            provider: `${id}_provider`,
            cardinality: "one",
            definition: {
              name,
              auth: {
                token: {
                  type: "secrets",
                  label: "API key",
                  fields: {},
                },
              },
            },
          },
        },
      },
      createdAt: "2026-12-15T00:00:00.000Z",
    },
    access: {
      app: id,
      creator: "user_2",
      audience: { kind: "private" },
      revision: "rev_1",
      canManage: access.canManage,
      canUse: access.canUse,
    },
    linkedAccounts: [],
    appLinks: [],
  };
}

describe("gatewayAccounts.logic", () => {
  it("counts a shared account once across multiple installed apps", () => {
    const apps = ["first", "second"].map((id) => ({
      ...makeResourceApp(id, id, "app", { canManage: true, canUse: true }),
      appLinks: ["default", "other"].map((requirement) => ({
        requirement,
        account: "shared",
        provider: "github",
        label: "Team",
      })),
    }));
    const accounts = classifyGatewayAccounts({ pendingApp: false, apps, accounts: [] });
    expect(accounts.personal).toHaveLength(0);
    expect(accounts.appLinked).toHaveLength(1);
    expect(accounts.appLinked[0]?.linkedApps.map((app) => app.id)).toEqual(["first", "second"]);
  });

  it("separates connectable targets from manage-only personal account targets", () => {
    const apps: GatewayResourceApp[] = [
      makeResourceApp("github", "GitHub", "user", { canManage: true, canUse: false }),
      makeResourceApp("linear", "Linear", "user", { canManage: false, canUse: true }),
      makeResourceApp("slack", "Slack", "app", { canManage: true, canUse: false }),
    ];

    expect(collectConnectTargets(apps).map((item) => item.appId)).toEqual(["linear", "slack"]);
    expect(collectBlockedConnectTargets(apps)).toEqual([
      {
        key: "github:user:default",
        appId: "github",
        appName: "GitHub",
        requirement: "default",
        providerId: "github_provider",
        providerName: "GitHub",
      },
    ]);
  });
});

it("does not report a past credential check as current after reconnecting", () => {
  const health = (current: boolean) => ({
    account: "a",
    info: null,
    infoCheckedAt: null,
    apps: [
      {
        app: "github",
        checkable: true,
        check: { current, checkedAt: "2026-12-20", status: "healthy" as const },
      },
    ],
  });
  expect(deriveAccountStatus(health(false)).label).toBe("Connected");
  expect(deriveAccountStatus(health(true)).label).toBe("Healthy");
});

it("keeps identity details out of account rows and preserves custom names", () => {
  expect(accountListLabel("Work <chris@example.com>", "Cal.com")).toBe("Cal.com");
  expect(accountListLabel("Your Executor access", "Executor")).toBe("Your Fide access");
  expect(accountListLabel("Executor development", "GitHub")).toBe("Executor development");
});
