import { describe, expect, it } from "vite-plus/test";

import type { GatewayError } from "./gatewayClient";
import {
  audienceKindLabel,
  buildAppAudience,
  appIssue,
  describeAudienceSaveFailure,
  describeAppAudience,
  describeAppSource,
  displayDirectory,
  describeGroupAccessLossWarning,
  describeGroupDraftRecovery,
  filterCatalogEntries,
  listAppAccountRequirements,
  mergeResourceDirectories,
  groupGatewayApps,
  parseAudienceKind,
  rebaseGroupSelection,
  rebuildGroupEditor,
  resolveAppCreatorName,
  reviewGroupEditor,
  reviewGroupSelection,
  sameGroupSelection,
  startGroupEditor,
  appAccounts,
  toggleGroupSelection,
  validateMcpImportInput,
} from "./gatewayApps.logic";
import type {
  GatewayApp,
  GatewayAppAccess,
  GatewayCatalogEntry,
  GatewayResourceAccount,
  GatewayResourceApp,
} from "./gatewaySchemas";
import { AUDIENCE_GROUP_MAX_COUNT } from "./gatewaySchemas";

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
  it("shows Fide for the built-in app without changing custom names or unrelated apps", () => {
    const copiedFrom = { name: "executor", reference: "r", commit: null };
    const apps = [
      makeApp({ name: "Executor", copiedFrom }),
      makeApp({ name: "My tools", copiedFrom }),
      makeApp({ name: "Executor" }),
    ].map((app) => ({ app, access: makeAccess(), linkedAccounts: [], appLinks: [] }));
    const { resources, catalog } = displayDirectory({ apps, accounts: [], pendingApp: false }, [
      {
        id: "r",
        package: "executor",
        name: "Executor",
        description: "Manage apps in Executor.",
        auth: [],
        icons: [],
      },
    ]);
    expect(resources.apps.map(({ app }) => app.name)).toEqual(["Fide", "My tools", "Executor"]);
    expect(apps[0]?.app.name).toBe("Executor");
    expect(catalog[0]?.name).toBe("Fide");
    expect(catalog[0]?.description).toBe("Manage your apps and connected accounts in Fide.");
    expect(describeAppSource(makeApp({ copiedFrom }))).toBe(catalog[0]?.description);
  });

  it("describes audiences, naming visible groups and counting hidden ones", () => {
    const groups = [
      { id: "grp_eng", name: "Engineering" },
      { id: "grp_ops", name: "Ops" },
    ];
    expect(describeAppAudience({ kind: "private" }, groups)).toBe("Only me");
    expect(describeAppAudience({ kind: "everyone" }, groups)).toBe("Everyone");
    expect(describeAppAudience({ kind: "groups", groups: ["grp_eng", "grp_ops"] }, groups)).toBe(
      "Groups: Engineering, Ops",
    );
    expect(describeAppAudience({ kind: "groups", groups: ["grp_eng", "grp_x"] }, groups)).toBe(
      "Groups: Engineering and 1 other group",
    );
    expect(describeAppAudience({ kind: "groups", groups: ["grp_x", "grp_y"] }, groups)).toBe(
      "2 groups",
    );
    expect(describeAppAudience({ kind: "groups", groups: ["grp_x"] }, [])).toBe("1 group");
  });

  it("labels private apps by creator when viewed by someone else", () => {
    const members = [
      { id: "mem_1", userId: "user_1", name: "Owner", email: "owner@example.com" },
      { id: "mem_2", userId: "user_2", name: "Chris", email: "chris@example.com" },
      { id: "mem_3", userId: "user_3", name: "  ", email: "nameless@example.com" },
    ];
    expect(
      describeAppAudience({ kind: "private" }, [], {
        creatorUserId: "user_1",
        currentUserId: "user_1",
        members,
      }),
    ).toBe("Only me");
    expect(
      describeAppAudience({ kind: "private" }, [], {
        creatorUserId: "user_2",
        currentUserId: "user_1",
        members,
      }),
    ).toBe("Only Chris");
    expect(
      audienceKindLabel("private", {
        creatorUserId: "user_3",
        currentUserId: "user_1",
        members,
      }),
    ).toBe("Only nameless@example.com");
    expect(
      audienceKindLabel("private", {
        creatorUserId: "user_departed",
        currentUserId: "user_1",
        members,
      }),
    ).toBe("Only creator");
    expect(
      audienceKindLabel("private", {
        creatorUserId: null,
        currentUserId: "user_1",
        members,
      }),
    ).toBe("Only creator");
    expect(resolveAppCreatorName("user_2", members)).toBe("Chris");
    expect(resolveAppCreatorName("user_missing", members)).toBeNull();
  });

  it("warns when selected groups would remove access for the viewer or app creator", () => {
    const members = [
      { id: "mem_owner", userId: "user_owner", name: "Owner", email: "owner@example.com" },
      { id: "mem_chris", userId: "user_chris", name: "Chris", email: "chris@example.com" },
      { id: "mem_other", userId: "user_other", name: "Pat", email: "pat@example.com" },
    ];
    const groups = [
      { id: "grp_owner", memberIds: ["mem_owner"] },
      { id: "grp_other", memberIds: ["mem_other"] },
      { id: "grp_both", memberIds: ["mem_owner", "mem_chris"] },
    ];

    // Owner switching Chris's private app to a group without Chris.
    expect(
      describeGroupAccessLossWarning({
        selectedGroupIds: ["grp_owner"],
        groups,
        members,
        creatorUserId: "user_chris",
        currentUserId: "user_owner",
        baseAudience: { kind: "private" },
        baseCanUse: false,
      }),
    ).toBe(
      "Chris (the app's creator) is not in the selected groups and will lose access to this app.",
    );

    // Owner switching an Everyone app created by Chris to a group containing neither of them.
    expect(
      describeGroupAccessLossWarning({
        selectedGroupIds: ["grp_other"],
        groups,
        members,
        creatorUserId: "user_chris",
        currentUserId: "user_owner",
        baseAudience: { kind: "everyone" },
        baseCanUse: true,
      }),
    ).toBe("You and Chris are not in the selected groups and will lose access to this app.");

    // Owner switching their own app to a group they are not in.
    expect(
      describeGroupAccessLossWarning({
        selectedGroupIds: ["grp_other"],
        groups,
        members,
        creatorUserId: "user_owner",
        currentUserId: "user_owner",
        baseAudience: { kind: "private" },
        baseCanUse: true,
      }),
    ).toBe("You are not in the selected groups and will lose access to this app.");

    // Both included -> no warning.
    expect(
      describeGroupAccessLossWarning({
        selectedGroupIds: ["grp_both"],
        groups,
        members,
        creatorUserId: "user_chris",
        currentUserId: "user_owner",
        baseAudience: { kind: "private" },
        baseCanUse: false,
      }),
    ).toBeNull();

    // Unknown/hidden group selected -> do not guess.
    expect(
      describeGroupAccessLossWarning({
        selectedGroupIds: ["grp_hidden"],
        groups,
        members,
        creatorUserId: "user_chris",
        currentUserId: "user_owner",
        baseAudience: { kind: "private" },
        baseCanUse: false,
      }),
    ).toBeNull();
  });

  it("builds audience payloads and requires at least one group", () => {
    expect(buildAppAudience("private", ["grp_eng"])).toEqual({
      ok: true,
      audience: { kind: "private" },
    });
    expect(buildAppAudience("everyone", [])).toEqual({ ok: true, audience: { kind: "everyone" } });
    expect(buildAppAudience("groups", ["grp_eng", "grp_eng", "grp_ops"])).toEqual({
      ok: true,
      audience: { kind: "groups", groups: ["grp_eng", "grp_ops"] },
    });
    expect(buildAppAudience("groups", [])).toEqual({
      ok: false,
      message: "Select at least one group.",
    });
    const groupIds = (count: number) => Array.from({ length: count }, (_, index) => `grp_${index}`);
    expect(buildAppAudience("groups", groupIds(AUDIENCE_GROUP_MAX_COUNT)).ok).toBe(true);
    expect(buildAppAudience("groups", groupIds(AUDIENCE_GROUP_MAX_COUNT + 1))).toEqual({
      ok: false,
      message: `Select at most ${AUDIENCE_GROUP_MAX_COUNT} groups.`,
    });
  });

  it("rebases the user's group edits onto access another manager changed", () => {
    // Started from [a, b]; the user removed b and added c. Meanwhile another manager saved
    // [a, b, hidden]; the hidden group stays, b stays removed, and c stays added.
    expect(
      rebaseGroupSelection({
        base: ["a", "b"],
        selected: ["a", "c"],
        latest: { kind: "groups", groups: ["a", "b", "hidden"] },
      }),
    ).toEqual(["a", "hidden", "c"]);
    // A group the user kept but another manager removed stays removed.
    expect(
      rebaseGroupSelection({
        base: ["a", "b"],
        selected: ["a", "b"],
        latest: { kind: "groups", groups: ["b"] },
      }),
    ).toEqual(["b"]);
    // Switching from another audience: the user's selection merges with the latest groups.
    expect(
      rebaseGroupSelection({
        base: [],
        selected: ["a"],
        latest: { kind: "groups", groups: ["x"] },
      }),
    ).toEqual(["x", "a"]);
    // The latest audience is no longer groups: the user's whole selection stands.
    expect(
      rebaseGroupSelection({
        base: ["a", "b"],
        selected: ["a", "c"],
        latest: { kind: "everyone" },
      }),
    ).toEqual(["a", "c"]);
  });

  it("separates gone groups from groups a member cannot see", () => {
    const groups = [{ id: "mine", name: "Mine" }];
    const saved = { kind: "groups", groups: ["mine", "theirs"] } as const;
    // A member: a saved group they cannot see is someone else's; any other unseen group is gone.
    expect(
      reviewGroupSelection({
        selected: ["mine", "theirs", "deleted"],
        groups,
        saved,
        seesAllGroups: false,
      }),
    ).toEqual({ unavailable: ["deleted"], hidden: ["theirs"] });
    // An owner or admin sees every group, so every unseen group is gone.
    expect(
      reviewGroupSelection({
        selected: ["mine", "theirs", "deleted"],
        groups,
        saved,
        seesAllGroups: true,
      }),
    ).toEqual({ unavailable: ["theirs", "deleted"], hidden: [] });
    expect(
      reviewGroupSelection({ selected: ["mine"], groups, saved, seesAllGroups: false }),
    ).toEqual({ unavailable: [], hidden: [] });
  });

  it("keeps a group shared during conflict recovery when the cached access is older", () => {
    // A member opened the editor on revision 1 and added "mine2". The save was refused; the cache
    // refresh read revision 2, but recovery read revision 3, where an admin had shared "theirs".
    const memberGroups = {
      groups: [
        { id: "mine", name: "Mine" },
        { id: "mine2", name: "Mine 2" },
      ],
      canManage: false,
    };
    const opened = startGroupEditor(
      "app_1",
      { revision: "rev_1", audience: { kind: "groups", groups: ["mine"] } },
      ["mine"],
    );
    const rebuilt = rebuildGroupEditor(
      { ...opened, selected: ["mine", "mine2"] },
      { revision: "rev_3", audience: { kind: "groups", groups: ["mine", "theirs"] } },
      memberGroups,
    );
    expect(rebuilt.editor).toMatchObject({
      baseRevision: "rev_3",
      baseAudience: { kind: "groups", groups: ["mine", "theirs"] },
      selected: ["mine", "theirs", "mine2"],
    });
    expect(rebuilt.message).toBe(
      "Access for this app changed while you were editing. Your edits were applied to the current access. Review the groups and save again.",
    );
    // The editor is reviewed against the revision it adopted, so "theirs" is someone else's grant
    // that only an owner or admin can change, not a gone group the member could remove.
    expect(reviewGroupEditor(rebuilt.editor, memberGroups)).toEqual({
      unavailable: [],
      hidden: ["theirs"],
    });
  });

  it("drops gone groups when rebuilding a refused group draft", () => {
    const opened = startGroupEditor(
      "app_1",
      { revision: "rev_1", audience: { kind: "groups", groups: ["mine", "left"] } },
      ["mine", "left"],
    );
    const rebuilt = rebuildGroupEditor(
      opened,
      { revision: "rev_1", audience: { kind: "groups", groups: ["mine", "left"] } },
      { groups: [{ id: "mine", name: "Mine" }], canManage: true },
    );
    expect(rebuilt.editor.selected).toEqual(["mine"]);
    expect(rebuilt.message).toBe(
      "1 selected group no longer exists or you are no longer in it, so it was removed from your selection. Review the groups and save again.",
    );
  });

  it("explains a rebuilt group draft, or defers to the gateway when nothing changed", () => {
    expect(describeGroupDraftRecovery({ accessChanged: false, removed: 0 })).toBeNull();
    expect(describeGroupDraftRecovery({ accessChanged: true, removed: 0 })).toBe(
      "Access for this app changed while you were editing. Your edits were applied to the current access. Review the groups and save again.",
    );
    expect(describeGroupDraftRecovery({ accessChanged: false, removed: 2 })).toBe(
      "2 selected groups no longer exist or you are no longer in them, so they were removed from your selection. Review the groups and save again.",
    );
  });

  it("parses audience kinds and edits group selections", () => {
    expect(parseAudienceKind("groups")).toBe("groups");
    expect(parseAudienceKind("nobody")).toBeNull();
    expect(toggleGroupSelection(["a"], "b", true)).toEqual(["a", "b"]);
    expect(toggleGroupSelection(["a", "b"], "a", false)).toEqual(["b"]);
    expect(sameGroupSelection(["a", "b"], ["b", "a"])).toBe(true);
    expect(sameGroupSelection(["a"], ["a", "b"])).toBe(false);
  });

  it("maps access conflicts to actionable messages", () => {
    const conflict = (reason?: string): GatewayError => ({
      kind: "api_error",
      status: 409,
      message: "Conflict",
      description: "Creator is not a member.",
      ...(reason === undefined ? {} : { reason }),
    });
    expect(describeAudienceSaveFailure(conflict("changed"))).toEqual({
      message: "Access for this app changed while you were editing. Review it and save again.",
      refresh: true,
    });
    expect(describeAudienceSaveFailure(conflict("groups_changed"))).toEqual({
      message: "A selected group was removed. Review the groups and save again.",
      refresh: true,
    });
    expect(describeAudienceSaveFailure(conflict("creator_unavailable")).message).toBe(
      "Creator is not a member.",
    );
    // A deleted group or one the actor left is refused as forbidden; the draft must be rebuilt.
    expect(
      describeAudienceSaveFailure({ kind: "forbidden", status: 403, message: "Forbidden" }),
    ).toEqual({ message: "Forbidden", refresh: true });
    expect(
      describeAudienceSaveFailure({ kind: "unavailable", message: "Could not reach the gateway." }),
    ).toEqual({ message: "Could not reach the gateway.", refresh: false });
  });

  it("names only what stops an app from working", () => {
    const account = (status: "healthy" | "credentials_rejected", current = true) =>
      ({
        account: {
          id: "acc_1",
          provider: "github",
          method: "oauth",
          label: "Work",
          description: null,
          owner: "org_1",
          createdAt: "2026-12-15T00:00:00.000Z",
        },
        provider: { id: "github", definition: { name: "GitHub", auth: {} } },
        health: {
          account: "acc_1",
          info: null,
          infoCheckedAt: null,
          apps: [
            {
              app: "app_1",
              checkable: true,
              check: { status, checkedAt: "2026-12-15T00:00:00.000Z", current },
            },
          ],
        },
      }) as unknown as GatewayResourceAccount;
    const entry = (app: Partial<GatewayApp> = {}, linkedAccounts: string[] = []) => ({
      app: makeApp({
        requirements: {
          accounts: {
            github: {
              scope: "user",
              provider: "github",
              definition: { name: "GitHub", auth: {} },
              cardinality: "one",
            },
          },
        },
        ...app,
      }),
      access: makeAccess(),
      linkedAccounts,
      appLinks: [],
    });
    const healthy = [account("healthy")];

    expect(appIssue(entry({ activeVersion: null }), [])).toBe("No version");
    expect(appIssue(entry({ activeVersion: null, hostDeployment: "dep_9" }), [])).toBe(
      "Not activated",
    );
    expect(appIssue(entry(), healthy)).toBe("Needs account");
    expect(appIssue(entry({}, ["acc_1"]), healthy)).toBeNull();
    expect(appIssue(entry({}, ["acc_1"]), [account("credentials_rejected")])).toBe("Sign in again");
    // An outdated check says nothing about the sign-in now.
    expect(appIssue(entry({}, ["acc_1"]), [account("credentials_rejected", false)])).toBeNull();
    // The gateway omits links for an app the caller can manage but not use.
    expect(
      appIssue({ ...entry(), access: { ...makeAccess(), canUse: false } }, healthy),
    ).toBeNull();
  });

  it("lists the linked accounts the caller can see, once each", () => {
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

    expect(appAccounts(entry, [])).toEqual({ shared: ["CI Bot"], personal: ["Personal account"] });
    expect(appAccounts({ ...entry, linkedAccounts: ["acc_bot"] }, [])).toEqual({
      shared: ["CI Bot"],
      personal: [],
    });
    const unlinked = { ...entry, appLinks: [], linkedAccounts: [] };
    expect(appAccounts(unlinked, [])).toEqual({ shared: [], personal: [] });
    expect(appAccounts({ ...unlinked, app: makeApp() }, [])).toBeNull();
    expect(appAccounts({ ...unlinked, access: makeAccess({ canUse: false }) }, [])).toBe("hidden");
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

it("groups apps by who can use them and keeps private apps owned by others separate", () => {
  const entry = (name: string, overrides: Partial<GatewayAppAccess> = {}): GatewayResourceApp => ({
    app: makeApp({ name }),
    access: makeAccess(overrides),
    linkedAccounts: [],
    appLinks: [],
  });
  const other = entry("Other", { creator: "someone", canUse: false });
  const mine = entry("Mine");
  const shared = entry("Shared", { audience: { kind: "groups", groups: ["team"] } });
  const team = entry("Team", { audience: { kind: "everyone" } });
  const another = entry("Another");
  expect(groupGatewayApps([other, team, mine, shared, another], "user_1")).toEqual([
    { title: "Only me", entries: [another, mine] },
    { title: "Selected groups", entries: [shared] },
    { title: "Everyone", entries: [team] },
    { title: "Other private apps", entries: [other] },
  ]);
  expect(groupGatewayApps([mine], null)).toEqual([
    { title: "Other private apps", entries: [mine] },
  ]);
  expect(groupGatewayApps([], null)).toEqual([]);
});
