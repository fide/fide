import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  type FideEnvironmentApiKey,
  type FideProviderEligibilityResult,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { FideProviderEligibilityState } from "../providerEligibility";
import {
  blockedProjectDefaultsWarning,
  changedKeyAccessFields,
  hasNoKeyEligibleProviders,
  isA2ACardDraftReady,
  keyDraftFromKey,
  keyDraftSettings,
  keyModelOverrideWarning,
  keyProviderBlockMessage,
  keyUpdateInput,
  newKeyDraft,
  normalizeAllowedOrigins,
  parseTurnLimitSeconds,
  selectClientProjects,
} from "./clientSettings.logic";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const project = (id: string, environmentId: EnvironmentId, title: string, isScratch?: boolean) => ({
  id: ProjectId.make(id),
  environmentId,
  title,
  ...(isScratch === undefined ? {} : { isScratch }),
});

const projects = [
  project("p2", envA, "Zeta"),
  project("p1", envA, "Alpha"),
  project("p1", envB, "Alpha"),
  project("scratch", envA, "Scratch", true),
];

const savedKey: FideEnvironmentApiKey = {
  id: "key-1",
  name: "Backend",
  prefix: "fide_proj_p1_",
  enabled: true,
  scope: { kind: "projects", projectIds: [ProjectId.make("p1")] },
  threadVisibility: "own-threads",
  accessLevel: "auto",
  protocols: ["sdk", "a2a"],
  turnLimitSeconds: 300,
  allowedOrigins: ["https://app.example.com"],
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("selectClientProjects", () => {
  it("lists one environment's non-scratch projects by title", () => {
    expect(selectClientProjects(projects, envA).map((t) => t.projectId)).toEqual(["p1", "p2"]);
    expect(selectClientProjects(projects, envB)).toEqual([
      { environmentId: envB, projectId: "p1", title: "Alpha" },
    ]);
  });
});

describe("normalizeAllowedOrigins", () => {
  it("splits on newlines and commas and trims blanks", () => {
    expect(
      normalizeAllowedOrigins(" https://a.example , http://localhost:5173\n\nhttps://b.example "),
    ).toEqual(["https://a.example", "http://localhost:5173", "https://b.example"]);
  });
});

describe("parseTurnLimitSeconds", () => {
  it("accepts whole numbers in range only", () => {
    expect(parseTurnLimitSeconds("600")).toBe(600);
    expect(parseTurnLimitSeconds("")).toBeNull();
    expect(parseTurnLimitSeconds("10")).toBeNull();
    expect(parseTurnLimitSeconds("90.5")).toBeNull();
    expect(parseTurnLimitSeconds("99999")).toBeNull();
  });
});

describe("keyDraftSettings", () => {
  const p1 = ProjectId.make("p1");

  it("round-trips a saved key through the form draft", () => {
    const result = keyDraftSettings(keyDraftFromKey(savedKey));
    expect(result).toEqual({
      settings: {
        name: "Backend",
        enabled: true,
        scope: { kind: "projects", projectIds: [p1] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
        protocols: ["sdk", "a2a"],
        turnLimitSeconds: 300,
        allowedOrigins: ["https://app.example.com"],
      },
    });
  });

  it("keeps origins and model override when a protocol is unchecked", () => {
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
    const result = keyDraftSettings({
      ...keyDraftFromKey({ ...savedKey, modelSelection }),
      protocols: ["mcp"],
    });
    expect(result).toMatchObject({
      settings: {
        protocols: ["mcp"],
        allowedOrigins: ["https://app.example.com"],
        modelSelection,
      },
    });
  });

  it("names what is missing", () => {
    const draft = { ...newKeyDraft([p1]), name: "Key" };
    expect(keyDraftSettings({ ...draft, name: "  " })).toHaveProperty("error");
    expect(keyDraftSettings({ ...draft, protocols: [] })).toHaveProperty("error");
    expect(keyDraftSettings({ ...draft, projectIds: [] })).toHaveProperty("error");
    expect(keyDraftSettings({ ...draft, scopeMode: "environment", projectIds: [] })).toHaveProperty(
      "settings",
    );
    expect(keyDraftSettings({ ...draft, turnLimitSeconds: "1" })).toHaveProperty("error");
  });
});

describe("keyUpdateInput", () => {
  it("restates the key's settings with the new enabled state", () => {
    expect(keyUpdateInput(savedKey, { enabled: false })).toEqual({
      keyId: "key-1",
      name: "Backend",
      enabled: false,
      scope: savedKey.scope,
      threadVisibility: "own-threads",
      accessLevel: "auto",
      protocols: ["sdk", "a2a"],
      turnLimitSeconds: 300,
      allowedOrigins: ["https://app.example.com"],
    });
  });
});

describe("changedKeyAccessFields", () => {
  it("lists only narrowed settings that drop open streams", () => {
    const draft = keyDraftFromKey(savedKey);
    expect(changedKeyAccessFields(savedKey, draft)).toEqual([]);
    expect(
      changedKeyAccessFields(savedKey, { ...draft, name: "Renamed", turnLimitSeconds: "900" }),
    ).toEqual([]);
    // Widening never drops open streams.
    expect(
      changedKeyAccessFields(savedKey, {
        ...draft,
        scopeMode: "environment",
        accessLevel: "full-access",
        threadVisibility: "all-threads",
        protocols: ["mcp", "sdk", "a2a"],
        allowedOriginsText: "https://app.example.com\nhttps://other.example.com",
      }),
    ).toEqual([]);
    // Narrowing each field reports it.
    expect(
      changedKeyAccessFields(
        {
          ...savedKey,
          scope: { kind: "environment" },
          threadVisibility: "all-threads",
        },
        {
          ...draft,
          scopeMode: "projects",
          projectIds: [ProjectId.make("p1")],
          accessLevel: "read-only",
          threadVisibility: "own-threads",
          protocols: ["sdk"],
          allowedOriginsText: "",
        },
      ),
    ).toEqual(["projects", "permissions", "thread visibility", "protocols", "allowed origins"]);
  });
});

describe("A2A Agent Card drafts", () => {
  const draft = {
    title: "Alpha agent",
    description: "Helps with Alpha",
    requireAuthForCard: false,
  };

  it("requires a name and description", () => {
    expect(isA2ACardDraftReady(draft)).toBe(true);
    expect(isA2ACardDraftReady({ ...draft, title: "   " })).toBe(false);
    expect(isA2ACardDraftReady({ ...draft, description: "  " })).toBe(false);
    expect(isA2ACardDraftReady({ ...draft, title: "x".repeat(201) })).toBe(false);
  });
});

describe("Environment API key provider eligibility", () => {
  const apiKeyInstance = ProviderInstanceId.make("claude-api");
  const oauthInstance = ProviderInstanceId.make("codex-oauth");
  const unknownInstance = ProviderInstanceId.make("cursor");
  const oauthMessage = "Codex is signed in with ChatGPT Pro, which is not usage-billed.";

  const loaded = (
    providers: FideProviderEligibilityResult["providers"],
  ): FideProviderEligibilityState => ({
    status: "loaded",
    result: { accessScope: "personal", restricted: true, hasOwner: true, providers },
  });
  const mixed = loaded([
    { instanceId: apiKeyInstance, driver: ProviderDriverKind.make("claudeAgent"), allowed: true },
    {
      instanceId: oauthInstance,
      driver: ProviderDriverKind.make("codex"),
      allowed: false,
      reason: "personal-oauth",
      message: oauthMessage,
    },
    {
      instanceId: unknownInstance,
      driver: ProviderDriverKind.make("cursor"),
      allowed: false,
      reason: "unsupported-provider",
    },
  ]);
  const pending: ReadonlyArray<FideProviderEligibilityState> = [
    { status: "loading" },
    { status: "error", message: "Connection lost" },
  ];
  const selection = (instanceId: ProviderInstanceId) => ({ instanceId, model: "m" });

  it("disables ineligible providers with the server's reason once loaded", () => {
    expect(keyProviderBlockMessage(mixed, apiKeyInstance)).toBeNull();
    expect(keyProviderBlockMessage(mixed, oauthInstance)).toBe(oauthMessage);
    expect(keyProviderBlockMessage(mixed, unknownInstance)).toMatch(/not usage-billed/);
    for (const state of pending) {
      expect(keyProviderBlockMessage(state, oauthInstance)).toBeNull();
    }
  });

  it("flags an existing ineligible override and nothing else", () => {
    expect(keyModelOverrideWarning(mixed, selection(oauthInstance))).toContain(oauthMessage);
    expect(keyModelOverrideWarning(mixed, selection(apiKeyInstance))).toBeNull();
    expect(keyModelOverrideWarning(mixed, undefined)).toBeNull();
    expect(keyModelOverrideWarning({ status: "loading" }, selection(oauthInstance))).toBeNull();
  });

  it("names every in-scope project whose default model is ineligible", () => {
    const projectDefaults = [
      { title: "Alpha", selection: selection(apiKeyInstance) },
      { title: "Beta", selection: selection(oauthInstance) },
      { title: "Gamma", selection: null },
      { title: "Delta", selection: selection(unknownInstance) },
    ];
    expect(blockedProjectDefaultsWarning(mixed, undefined, projectDefaults)).toMatch(
      /^The default models of Beta and Delta use /,
    );
    expect(blockedProjectDefaultsWarning(mixed, undefined, projectDefaults.slice(0, 2))).toMatch(
      /^The default model of Beta uses /,
    );
    expect(blockedProjectDefaultsWarning(mixed, undefined, projectDefaults.slice(0, 1))).toBeNull();
    // An override replaces every project default, so their providers no longer matter.
    expect(
      blockedProjectDefaultsWarning(mixed, selection(apiKeyInstance), projectDefaults),
    ).toBeNull();
    for (const state of pending) {
      expect(blockedProjectDefaultsWarning(state, undefined, projectDefaults)).toBeNull();
    }
  });

  it("reports no usage-billed providers only once eligibility has loaded", () => {
    expect(hasNoKeyEligibleProviders(mixed)).toBe(false);
    expect(
      hasNoKeyEligibleProviders(
        loaded([
          {
            instanceId: oauthInstance,
            driver: ProviderDriverKind.make("codex"),
            allowed: false,
            reason: "personal-oauth",
          },
        ]),
      ),
    ).toBe(true);
    expect(hasNoKeyEligibleProviders(loaded([]))).toBe(true);
    for (const state of pending) {
      expect(hasNoKeyEligibleProviders(state)).toBe(false);
    }
    expect(hasNoKeyEligibleProviders({ status: "unrestricted" })).toBe(false);
  });
});
