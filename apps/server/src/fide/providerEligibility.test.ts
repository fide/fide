// @effect-diagnostics nodeBuiltinImport:off -- Exercises the real filesystem adapter in a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  createProviderAuthInspector,
  evaluateProviderEligibility,
  nodeAuthFileSystem,
  providerEligibilityExemption,
  verifyWarmSessionCredential,
  type AuthFileSystem,
  type ProviderAuthStatus,
  type ProviderEligibilityContext,
  type ProviderEligibilityInput,
} from "./providerEligibility.ts";

const NON_OWNER: ProviderEligibilityContext = {
  accessScope: "shared",
  ownerUserId: "user_owner",
  callerUserId: "user_teammate",
  isLoopback: false,
};

const TEAM_SANDBOX: ProviderEligibilityContext = {
  accessScope: "shared",
  ownerUserId: null,
  callerUserId: "user_teammate",
  isLoopback: false,
};

function evaluate(context: ProviderEligibilityContext, authStatus: ProviderAuthStatus) {
  return evaluateProviderEligibility({ ...context, provider: authStatus.provider, authStatus });
}

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(claims)}.sig`;
}

describe("provider × auth type table", () => {
  const allowed: ReadonlyArray<ProviderAuthStatus> = [
    { provider: "claudeAgent", method: "apiKey" },
    { provider: "claudeAgent", method: "bedrock" },
    { provider: "claudeAgent", method: "vertex" },
    { provider: "codex", method: "apiKey" },
    { provider: "codex", method: "amazonBedrock" },
    { provider: "codex", method: "gcp" },
    { provider: "antigravity", method: "gemini-api-key" },
    { provider: "antigravity", method: "agent-platform" },
  ];

  const allowedCases = allowed.flatMap((status) => [
    { status, label: "non-owner", context: NON_OWNER },
    { status, label: "team sandbox", context: TEAM_SANDBOX },
  ]);
  it.each(allowedCases)("allows $status.provider $status.method for a $label", (testCase) => {
    expect(evaluate(testCase.context, testCase.status)).toEqual({
      allowed: true,
      reason: "commercial-credential",
    });
  });

  const blocked: ReadonlyArray<{
    readonly status: ProviderAuthStatus;
    readonly reason: string;
    readonly message: RegExp;
  }> = [
    {
      status: { provider: "claudeAgent", method: "oauth", plan: "pro" },
      reason: "personal-oauth",
      message: /personal Claude Pro login.*can't be shared/,
    },
    {
      status: { provider: "claudeAgent", method: "oauth", plan: "max" },
      reason: "personal-oauth",
      message: /personal Claude Max login/,
    },
    {
      status: { provider: "claudeAgent", method: "oauth", plan: "claude_max_20x_subscription" },
      reason: "personal-oauth",
      message: /personal Claude Max login/,
    },
    {
      status: { provider: "claudeAgent", method: "oauth", plan: "team" },
      reason: "seat-oauth",
      message: /per-user Claude Team login.*licensed to one person/,
    },
    {
      status: { provider: "claudeAgent", method: "oauth", plan: "enterprise" },
      reason: "seat-oauth",
      message: /per-user Claude Enterprise login/,
    },
    {
      status: { provider: "claudeAgent", method: "oauth", plan: null },
      reason: "oauth-unknown-plan",
      message: /subscription login/,
    },
    {
      status: { provider: "claudeAgent", method: "oauth", plan: "future-plan" },
      reason: "oauth-unknown-plan",
      message: /subscription login/,
    },
    {
      status: { provider: "claudeAgent", method: "unknown" },
      reason: "unknown-auth",
      message: /can't verify how Claude is signed in/,
    },
    {
      status: { provider: "codex", method: "chatgpt", plan: "plus" },
      reason: "personal-oauth",
      message: /personal ChatGPT Plus login/,
    },
    {
      status: { provider: "codex", method: "chatgpt", plan: "prolite" },
      reason: "personal-oauth",
      message: /personal ChatGPT Pro login/,
    },
    {
      status: { provider: "codex", method: "chatgpt", plan: "team" },
      reason: "seat-oauth",
      message: /per-user ChatGPT Business login/,
    },
    {
      status: { provider: "codex", method: "chatgpt", plan: "business" },
      reason: "seat-oauth",
      message: /per-user ChatGPT Business login/,
    },
    {
      status: { provider: "codex", method: "chatgpt", plan: "enterprise_cbp_usage_based" },
      reason: "seat-oauth",
      message: /per-user ChatGPT Enterprise login/,
    },
    {
      status: { provider: "codex", method: "chatgpt", plan: "unknown" },
      reason: "oauth-unknown-plan",
      message: /subscription login/,
    },
    {
      status: { provider: "codex", method: "unknown" },
      reason: "unknown-auth",
      message: /can't verify how Codex is signed in/,
    },
    {
      status: { provider: "antigravity", method: "oauth-personal" },
      reason: "personal-oauth",
      message: /personal Google account login/,
    },
    {
      status: { provider: "antigravity", method: "oauth-business" },
      reason: "seat-oauth",
      message: /per-user Gemini Enterprise login/,
    },
    {
      status: { provider: "antigravity", method: "unknown" },
      reason: "unknown-auth",
      message: /can't verify how Antigravity is signed in/,
    },
    {
      status: { provider: "antigravity", method: "some-new-method" },
      reason: "unknown-auth",
      message: /can't verify/,
    },
  ];

  it.each(blocked)(
    "blocks $status.provider $status.method $status.plan for a non-owner",
    (testCase) => {
      const decision = evaluate(NON_OWNER, testCase.status);
      expect(decision).toMatchObject({ allowed: false, reason: testCase.reason });
      if (decision.allowed) throw new Error("expected a blocked decision");
      expect(decision.message).toMatch(testCase.message);
      expect(decision.message).toContain("the environment owner");
      expect(decision.message).toContain("suggest a message for the owner");
      expect(decision.message).toContain("hand this thread off to your own environment");
    },
  );

  it("names the usage-billed credentials each provider accepts", () => {
    const message = (provider: string, method: string) => {
      const decision = evaluate(NON_OWNER, { provider, method });
      if (decision.allowed) throw new Error("expected a blocked decision");
      return decision.message;
    };
    expect(message("claudeAgent", "oauth")).toContain(
      "an Anthropic Console API key, Amazon Bedrock, or Google Vertex AI",
    );
    expect(message("codex", "chatgpt")).toContain(
      "an OpenAI API key, Amazon Bedrock, or Google Vertex AI",
    );
    expect(message("antigravity", "oauth-personal")).toContain(
      "a Gemini API key or Google Cloud Agent Platform (Vertex)",
    );
  });

  it("has no owner to approve a message on a team sandbox, so it points to hand-off and an admin", () => {
    const decision = evaluate(TEAM_SANDBOX, {
      provider: "claudeAgent",
      method: "oauth",
      plan: "pro",
    });
    if (decision.allowed) throw new Error("expected a blocked decision");
    expect(decision.message).toContain("a workspace admin");
    expect(decision.message).not.toContain("suggest a message");
    expect(decision.message).toContain("hand this thread off to your own environment");
    expect(
      evaluate(TEAM_SANDBOX, { provider: "codex", method: "chatgpt", plan: "team" }),
    ).toMatchObject({ allowed: false, reason: "seat-oauth" });
  });

  const unsupportedCases = ["cursor", "opencode", "grok", "some-acp-agent"].flatMap((provider) =>
    ["apiKey", "oauth", "unknown"].map((method) => ({ provider, method })),
  );
  it.each(unsupportedCases)("fails closed for $provider ($method)", ({ provider, method }) => {
    const decision = evaluate(NON_OWNER, { provider, method });
    expect(decision).toMatchObject({ allowed: false, reason: "unsupported-provider" });
    if (decision.allowed) throw new Error("expected a blocked decision");
    expect(decision.message).toContain(`how ${provider} is billed`);
    expect(decision.message).not.toContain("needs to connect");
  });

  it("does not let one provider's status vouch for another", () => {
    const input: ProviderEligibilityInput = {
      ...NON_OWNER,
      provider: "codex",
      authStatus: { provider: "claudeAgent", method: "apiKey" },
    };
    expect(evaluateProviderEligibility(input)).toMatchObject({
      allowed: false,
      reason: "unknown-auth",
    });
  });

  it("does not treat inherited object keys as providers or methods", () => {
    expect(evaluate(NON_OWNER, { provider: "constructor", method: "apiKey" })).toMatchObject({
      allowed: false,
      reason: "unsupported-provider",
    });
    expect(evaluate(NON_OWNER, { provider: "codex", method: "constructor" })).toMatchObject({
      allowed: false,
    });
  });
});

describe("caller-aware exemptions", () => {
  const oauth: ProviderAuthStatus = { provider: "claudeAgent", method: "oauth", plan: "team" };
  const unknown: ProviderAuthStatus = { provider: "codex", method: "unknown" };

  it("lets the environment owner run any auth on their own Shared environment", () => {
    const owner = { ...NON_OWNER, callerUserId: "user_owner" };
    expect(evaluate(owner, oauth)).toEqual({ allowed: true, reason: "owner" });
    expect(evaluate(owner, unknown)).toEqual({ allowed: true, reason: "owner" });
  });

  it("lets loopback callers run any auth, including on a team sandbox", () => {
    expect(evaluate({ ...NON_OWNER, isLoopback: true }, oauth)).toEqual({
      allowed: true,
      reason: "loopback",
    });
    expect(evaluate({ ...TEAM_SANDBOX, isLoopback: true }, oauth)).toEqual({
      allowed: true,
      reason: "loopback",
    });
  });

  it.each(["personal", "local"] as const)(
    "leaves %s environments unrestricted for every caller",
    (accessScope) => {
      expect(evaluate({ ...NON_OWNER, accessScope }, oauth)).toEqual({
        allowed: true,
        reason: "access-scope",
      });
      expect(evaluate({ ...TEAM_SANDBOX, accessScope }, unknown)).toEqual({
        allowed: true,
        reason: "access-scope",
      });
    },
  );

  it("never treats a team sandbox's null owner as matching a null caller", () => {
    const anonymous = { ...TEAM_SANDBOX, callerUserId: null };
    expect(providerEligibilityExemption(anonymous)).toBeNull();
    expect(evaluate(anonymous, oauth)).toMatchObject({ allowed: false, reason: "seat-oauth" });
  });

  it("holds an unidentified caller on an owned environment to the table", () => {
    expect(evaluate({ ...NON_OWNER, callerUserId: null }, oauth)).toMatchObject({
      allowed: false,
    });
  });

  it("does not let a team sandbox caller become an owner by id", () => {
    expect(evaluate({ ...TEAM_SANDBOX, callerUserId: "user_owner" }, oauth)).toMatchObject({
      allowed: false,
    });
  });
});

describe("commercial-only policy and denial audiences", () => {
  const PERSONAL_OWNER: ProviderEligibilityContext = {
    accessScope: "personal",
    ownerUserId: null,
    callerUserId: null,
    isLoopback: false,
  };
  const SHARED_OWNER: ProviderEligibilityContext = { ...NON_OWNER, callerUserId: "user_owner" };
  const exempted: ReadonlyArray<ProviderEligibilityContext> = [
    PERSONAL_OWNER,
    { ...PERSONAL_OWNER, accessScope: "local" },
    { ...PERSONAL_OWNER, isLoopback: true },
    SHARED_OWNER,
    { ...NON_OWNER, isLoopback: true },
  ];
  const blockedStatuses: ReadonlyArray<ProviderAuthStatus> = [
    { provider: "claudeAgent", method: "oauth", plan: "pro" },
    { provider: "claudeAgent", method: "oauth", plan: "max" },
    { provider: "claudeAgent", method: "oauth", plan: "team" },
    { provider: "claudeAgent", method: "oauth", plan: null },
    { provider: "codex", method: "chatgpt", plan: "pro" },
    { provider: "codex", method: "chatgpt", plan: "business" },
    { provider: "antigravity", method: "oauth-personal" },
    { provider: "codex", method: "unknown" },
    { provider: "cursor", method: "apiKey" },
  ];
  const blockedMessage = (context: ProviderEligibilityContext, status: ProviderAuthStatus) => {
    const decision = evaluate(context, status);
    if (decision.allowed) throw new Error("expected a blocked decision");
    return decision.message;
  };

  it("holds every caller to usage-billed credentials, with no scope, loopback, or owner exemption", () => {
    for (const base of exempted) {
      const context = { ...base, requireCommercial: true };
      expect(providerEligibilityExemption(context)).toBeNull();
      for (const status of blockedStatuses) {
        expect(evaluate(context, status)).toMatchObject({ allowed: false });
      }
      for (const method of ["apiKey", "bedrock", "vertex"]) {
        expect(evaluate(context, { provider: "claudeAgent", method })).toEqual({
          allowed: true,
          reason: "commercial-credential",
        });
      }
    }
  });

  it("explains the rule to an Environment API key's operator with their plan, not teammate advice", () => {
    const operator = { ...PERSONAL_OWNER, requireCommercial: true, audience: "operator" } as const;
    expect(blockedMessage(operator, { provider: "codex", method: "chatgpt", plan: "pro" })).toBe(
      "Codex is signed in with a personal ChatGPT Pro login. Environment API keys require a usage-billed credential (API key, Amazon Bedrock, or Google Vertex AI). Connect an OpenAI API key, Amazon Bedrock, or Google Vertex AI to use Codex with Environment API keys.",
    );
    expect(
      blockedMessage(operator, { provider: "claudeAgent", method: "oauth", plan: "team" }),
    ).toMatch(
      /^Claude is signed in with a per-user Claude Team login\. Environment API keys require/,
    );
    for (const status of blockedStatuses) {
      const message = blockedMessage(operator, status);
      expect(message).toContain("Environment API keys require a usage-billed credential");
      expect(message).not.toMatch(/shared environment|teammate|suggest a message|hand this thread/);
    }
  });

  it("tells external callers what is needed without the operator's plan or web-client advice", () => {
    const contexts: ReadonlyArray<ProviderEligibilityContext> = [
      { ...PERSONAL_OWNER, requireCommercial: true, audience: "external" },
      { ...NON_OWNER, audience: "external" },
      { ...TEAM_SANDBOX, audience: "external" },
    ];
    for (const context of contexts) {
      for (const status of blockedStatuses) {
        const message = blockedMessage(context, status);
        expect(message).toMatch(/can't run turns for external clients/);
        expect(message).not.toMatch(
          /Pro|Max|Team|Business|Plus|Google account|personal|per-user|subscription|teammate|suggest a message|hand this thread/,
        );
      }
    }
    expect(
      blockedMessage(contexts[0]!, { provider: "claudeAgent", method: "oauth", plan: "max" }),
    ).toBe(
      "This environment's Claude credential can't run turns for external clients, which need an Anthropic Console API key, Amazon Bedrock, or Google Vertex AI. Ask the environment owner to connect one.",
    );
  });

  it("checks warm sessions against the commercial-only rule", () => {
    const context = { ...PERSONAL_OWNER, requireCommercial: true };
    const apiKey = { status: { provider: "claudeAgent", method: "apiKey" }, fingerprint: "key-1" };
    const rotated = { status: { provider: "claudeAgent", method: "apiKey" }, fingerprint: "key-2" };
    const oauth = {
      status: { provider: "claudeAgent", method: "oauth", plan: "max" },
      fingerprint: "oauth-1",
    };
    expect(
      verifyWarmSessionCredential({ ...context, recorded: apiKey, current: oauth }),
    ).toMatchObject({ action: "reject", decision: { reason: "personal-oauth" } });
    expect(verifyWarmSessionCredential({ ...context, recorded: apiKey, current: rotated })).toEqual(
      { action: "recycle", reason: "credential-changed" },
    );
    expect(verifyWarmSessionCredential({ ...context, recorded: apiKey, current: apiKey })).toEqual({
      action: "reuse",
    });
  });
});

/** In-memory credential files whose mtimes the test controls. */
function fakeFileSystem() {
  const files = new Map<string, { text: string; mtimeMs: number }>();
  let reads = 0;
  const fileSystem: AuthFileSystem = {
    stat: async (file) => {
      const entry = files.get(file);
      return entry ? { mtimeMs: entry.mtimeMs, size: entry.text.length } : null;
    },
    readText: async (file) => {
      reads += 1;
      return files.get(file)?.text ?? null;
    },
  };
  return {
    fileSystem,
    write: (file: string, text: string, mtimeMs: number) => files.set(file, { text, mtimeMs }),
    remove: (file: string) => files.delete(file),
    readCount: () => reads,
  };
}

const HOME = "/home/test";
const CLAUDE_CREDENTIALS = NodePath.join(HOME, ".claude", ".credentials.json");
const CLAUDE_ACCOUNT_CONFIG = NodePath.join(HOME, ".claude.json");
const CLAUDE_SETTINGS = NodePath.join(HOME, ".claude", "settings.json");
const CODEX_AUTH = NodePath.join(HOME, ".codex", "auth.json");
const CODEX_CONFIG = NodePath.join(HOME, ".codex", "config.toml");

const claudeInput = (environment: Record<string, string | undefined> = {}) => ({
  provider: "claudeAgent",
  environment,
  homeDirectory: HOME,
});
const codexInput = (environment: Record<string, string | undefined> = {}) => ({
  provider: "codex",
  environment,
  homeDirectory: HOME,
});

describe("provider auth inspection", () => {
  it("reads Claude Code's precedence: cloud provider, API credentials, then subscription login", async () => {
    const fake = fakeFileSystem();
    fake.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: "team", accessToken: "secret" } }),
      1,
    );
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });

    expect((await inspect(claudeInput())).status).toEqual({
      provider: "claudeAgent",
      method: "oauth",
      plan: "team",
    });
    expect((await inspect(claudeInput({ ANTHROPIC_API_KEY: "sk-1" }))).status.method).toBe(
      "apiKey",
    );
    expect((await inspect(claudeInput({ ANTHROPIC_AUTH_TOKEN: "tok" }))).status.method).toBe(
      "apiKey",
    );
    expect(
      (await inspect(claudeInput({ ANTHROPIC_API_KEY: "sk-1", CLAUDE_CODE_USE_VERTEX: "1" })))
        .status.method,
    ).toBe("vertex");
    expect(
      (await inspect(claudeInput({ CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_BEDROCK: "true" })))
        .status.method,
    ).toBe("bedrock");
    expect(
      (await inspect(claudeInput({ CLAUDE_CODE_USE_BEDROCK: "0", ANTHROPIC_API_KEY: "  " }))).status
        .method,
    ).toBe("oauth");
    expect((await inspect(claudeInput({ CLAUDE_CODE_OAUTH_TOKEN: "t" }))).status).toEqual({
      provider: "claudeAgent",
      method: "oauth",
      plan: null,
    });
  });

  it("reports unknown for Claude without any credential, or with an unreadable credentials file", async () => {
    const fake = fakeFileSystem();
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });
    expect((await inspect(claudeInput())).status.method).toBe("unknown");

    fake.write(CLAUDE_CREDENTIALS, "{not json", 1);
    expect((await inspect(claudeInput())).status.method).toBe("unknown");
    fake.write(CLAUDE_CREDENTIALS, JSON.stringify({ somethingElse: true }), 2);
    expect((await inspect(claudeInput())).status.method).toBe("unknown");
  });

  it("honors CLAUDE_CONFIG_DIR over the home directory", async () => {
    const fake = fakeFileSystem();
    fake.write("/srv/claude/.credentials.json", JSON.stringify({ claudeAiOauth: {} }), 1);
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });
    expect((await inspect(claudeInput())).status.method).toBe("unknown");
    expect((await inspect(claudeInput({ CLAUDE_CONFIG_DIR: "/srv/claude" }))).status.method).toBe(
      "oauth",
    );
  });

  it("recognizes Anthropic Console primaryApiKey in .claude.json over leftover claudeAiOauth", async () => {
    const fake = fakeFileSystem();
    fake.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: "pro", accessToken: "oauth-secret" } }),
      1,
    );
    fake.write(
      CLAUDE_ACCOUNT_CONFIG,
      JSON.stringify({ primaryApiKey: "sk-ant-console-secret", numStartups: 1 }),
      1,
    );
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });

    const consoleKey = await inspect(claudeInput());
    expect(consoleKey.status).toEqual({ provider: "claudeAgent", method: "apiKey" });
    expect(JSON.stringify(consoleKey)).not.toContain("sk-ant-console-secret");

    // Unrelated `.claude.json` writes must not change the credential fingerprint.
    fake.write(
      CLAUDE_ACCOUNT_CONFIG,
      JSON.stringify({ primaryApiKey: "sk-ant-console-secret", numStartups: 2 }),
      2,
    );
    expect((await inspect(claudeInput())).fingerprint).toBe(consoleKey.fingerprint);

    // Rotating the console key changes the fingerprint.
    fake.write(
      CLAUDE_ACCOUNT_CONFIG,
      JSON.stringify({ primaryApiKey: "sk-ant-console-rotated", numStartups: 2 }),
      3,
    );
    expect((await inspect(claudeInput())).fingerprint).not.toBe(consoleKey.fingerprint);

    // `CLAUDE_CODE_OAUTH_TOKEN` still overrides `primaryApiKey`.
    expect((await inspect(claudeInput({ CLAUDE_CODE_OAUTH_TOKEN: "oat-1" }))).status).toEqual({
      provider: "claudeAgent",
      method: "oauth",
      plan: null,
    });

    // When `CLAUDE_CONFIG_DIR` is set, `.claude.json` lives inside it rather than `$HOME`.
    expect((await inspect(claudeInput({ CLAUDE_CONFIG_DIR: "/srv/claude" }))).status.method).toBe(
      "unknown",
    );
    fake.write("/srv/claude/.claude.json", JSON.stringify({ primaryApiKey: "sk-ant-dir-key" }), 1);
    expect((await inspect(claudeInput({ CLAUDE_CONFIG_DIR: "/srv/claude" }))).status.method).toBe(
      "apiKey",
    );
  });

  it("reads Claude auth env vars from settings.json with Claude Code precedence", async () => {
    const fake = fakeFileSystem();
    fake.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: "pro" } }),
      1,
    );
    fake.write(
      CLAUDE_SETTINGS,
      JSON.stringify({ env: { ANTHROPIC_API_KEY: "sk-ant-settings-secret" } }),
      1,
    );
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });

    const fromSettings = await inspect(claudeInput({ CLAUDE_CODE_OAUTH_TOKEN: "oat-1" }));
    expect(fromSettings.status.method).toBe("apiKey");
    expect(JSON.stringify(fromSettings)).not.toContain("sk-ant-settings-secret");

    fake.write(CLAUDE_SETTINGS, JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: "1" } }), 2);
    expect((await inspect(claudeInput({ CLAUDE_CODE_USE_BEDROCK: "0" }))).status.method).toBe(
      "bedrock",
    );
  });

  it("reads Codex auth.json for apiKey and ChatGPT logins, with the plan from the id token", async () => {
    const fake = fakeFileSystem();
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });

    fake.write(CODEX_AUTH, JSON.stringify({ OPENAI_API_KEY: "sk-x", tokens: null }), 1);
    expect((await inspect(codexInput())).status).toEqual({ provider: "codex", method: "apiKey" });

    fake.write(
      CODEX_AUTH,
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: {
          id_token: jwt({ "https://api.openai.com/auth": { chatgpt_plan_type: "business" } }),
        },
      }),
      2,
    );
    expect((await inspect(codexInput())).status).toEqual({
      provider: "codex",
      method: "chatgpt",
      plan: "business",
    });

    fake.write(CODEX_AUTH, JSON.stringify({ tokens: { id_token: "garbage" } }), 3);
    expect((await inspect(codexInput())).status).toEqual({
      provider: "codex",
      method: "chatgpt",
      plan: null,
    });

    fake.write(CODEX_AUTH, JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-x" }), 4);
    expect((await inspect(codexInput())).status.method).toBe("apiKey");
  });

  it("detects Codex API-key env and top-level Bedrock config ahead of auth.json", async () => {
    const fake = fakeFileSystem();
    fake.write(CODEX_AUTH, JSON.stringify({ tokens: { id_token: jwt({}) } }), 1);
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });
    expect((await inspect(codexInput())).status.method).toBe("chatgpt");
    expect((await inspect(codexInput({ CODEX_API_KEY: "sk-1" }))).status.method).toBe("apiKey");

    fake.write(CODEX_CONFIG, 'model = "x"\nmodel_provider = "amazon-bedrock"\n', 2);
    expect((await inspect(codexInput())).status.method).toBe("amazonBedrock");

    fake.write(CODEX_CONFIG, 'model = "x"\nmodel_provider = "gcp"\n', 3);
    expect((await inspect(codexInput())).status.method).toBe("gcp");

    // A `model_provider` inside a table does not select the active provider.
    fake.write(CODEX_CONFIG, '[profiles.work]\nmodel_provider = "amazon-bedrock"\n', 4);
    expect((await inspect(codexInput())).status.method).toBe("chatgpt");
    fake.write(CODEX_CONFIG, '[profiles.work]\nmodel_provider = "gcp"\n', 5);
    expect((await inspect(codexInput())).status.method).toBe("chatgpt");
  });

  it("reports unknown for Codex with no or unreadable auth", async () => {
    const fake = fakeFileSystem();
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });
    expect((await inspect(codexInput())).status.method).toBe("unknown");
    fake.write(CODEX_AUTH, "nope", 1);
    expect((await inspect(codexInput())).status.method).toBe("unknown");
  });

  it("takes Antigravity's method from its configured auth method and rejects anything else", async () => {
    const { inspect } = createProviderAuthInspector({ fileSystem: fakeFileSystem().fileSystem });
    const input = (configuredAuthMethod?: string) => ({
      provider: "antigravity",
      environment: {},
      homeDirectory: HOME,
      configuredAuthMethod,
    });
    for (const method of ["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"]) {
      expect((await inspect(input(method))).status.method).toBe(method);
    }
    expect((await inspect(input())).status.method).toBe("unknown");
    expect((await inspect(input("surprise"))).status.method).toBe("unknown");
  });

  it("reports providers without detection as unknown", async () => {
    const { inspect } = createProviderAuthInspector({ fileSystem: fakeFileSystem().fileSystem });
    expect(
      (await inspect({ provider: "cursor", environment: {}, homeDirectory: HOME })).status,
    ).toEqual({ provider: "cursor", method: "unknown" });
  });

  it("never keeps credential values in the snapshot", async () => {
    const fake = fakeFileSystem();
    fake.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: "pro", accessToken: "file-secret" } }),
      1,
    );
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });
    for (const environment of [{}, { ANTHROPIC_API_KEY: "env-secret" }]) {
      const serialized = JSON.stringify(await inspect(claudeInput(environment)));
      expect(serialized).not.toContain("file-secret");
      expect(serialized).not.toContain("env-secret");
    }
  });
});

describe("auth inspection cache", () => {
  it("serves repeated turns from cache and re-reads only when a credential file changes", async () => {
    const fake = fakeFileSystem();
    fake.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: "pro" } }),
      1,
    );
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });

    const first = await inspect(claudeInput());
    expect(await inspect(claudeInput())).toBe(first);
    expect(await inspect(claudeInput())).toBe(first);
    expect(fake.readCount()).toBe(1);

    // `claude login` as a different plan rewrites the file.
    fake.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: "enterprise" } }),
      2,
    );
    const second = await inspect(claudeInput());
    expect(second.status).toEqual({ provider: "claudeAgent", method: "oauth", plan: "enterprise" });
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(fake.readCount()).toBe(2);
  });

  it("invalidates when the credentials file is created, replaced by a size change, or removed", async () => {
    const fake = fakeFileSystem();
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });
    expect((await inspect(claudeInput())).status.method).toBe("unknown");

    fake.write(CLAUDE_CREDENTIALS, JSON.stringify({ claudeAiOauth: {} }), 1);
    expect((await inspect(claudeInput())).status.method).toBe("oauth");

    // Same mtime, different size.
    fake.write(CLAUDE_CREDENTIALS, JSON.stringify({ nothing: "left here" }), 1);
    expect((await inspect(claudeInput())).status.method).toBe("unknown");

    fake.write(CLAUDE_CREDENTIALS, JSON.stringify({ claudeAiOauth: {} }), 3);
    expect((await inspect(claudeInput())).status.method).toBe("oauth");
    fake.remove(CLAUDE_CREDENTIALS);
    expect((await inspect(claudeInput())).status.method).toBe("unknown");
  });

  it("invalidates when a relevant env var changes, but not an unrelated one", async () => {
    const fake = fakeFileSystem();
    fake.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: "pro" } }),
      1,
    );
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });

    const oauth = await inspect(claudeInput());
    expect((await inspect(claudeInput({ UNRELATED: "x" }))).fingerprint).toBe(oauth.fingerprint);

    const apiKey = await inspect(claudeInput({ ANTHROPIC_API_KEY: "sk-1" }));
    expect(apiKey.status.method).toBe("apiKey");
    expect(apiKey.fingerprint).not.toBe(oauth.fingerprint);

    // Rotating the key is a different credential even though the method is unchanged.
    const rotated = await inspect(claudeInput({ ANTHROPIC_API_KEY: "sk-2" }));
    expect(rotated.status.method).toBe("apiKey");
    expect(rotated.fingerprint).not.toBe(apiKey.fingerprint);

    expect((await inspect(claudeInput())).status.method).toBe("oauth");
  });

  it("caches each provider and config directory separately", async () => {
    const fake = fakeFileSystem();
    fake.write(CLAUDE_CREDENTIALS, JSON.stringify({ claudeAiOauth: {} }), 1);
    fake.write("/srv/claude/.credentials.json", JSON.stringify({ nothing: "here at all" }), 1);
    fake.write(CODEX_AUTH, JSON.stringify({ OPENAI_API_KEY: "sk" }), 1);
    const { inspect } = createProviderAuthInspector({ fileSystem: fake.fileSystem });

    expect((await inspect(claudeInput())).status.method).toBe("oauth");
    expect((await inspect(claudeInput({ CLAUDE_CONFIG_DIR: "/srv/claude" }))).status.method).toBe(
      "unknown",
    );
    expect((await inspect(codexInput())).status.method).toBe("apiKey");
    expect((await inspect(claudeInput())).status.method).toBe("oauth");
  });

  it("invalidates Antigravity when its configured method changes", async () => {
    const { inspect } = createProviderAuthInspector({ fileSystem: fakeFileSystem().fileSystem });
    const base = { provider: "antigravity", environment: {}, homeDirectory: HOME };
    const oauth = await inspect({ ...base, configuredAuthMethod: "oauth-personal" });
    const key = await inspect({ ...base, configuredAuthMethod: "gemini-api-key" });
    expect(key.status.method).toBe("gemini-api-key");
    expect(key.fingerprint).not.toBe(oauth.fingerprint);
  });
});

describe("node auth file system", () => {
  it("reports missing files as null and surfaces other failures", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fide-auth-"));
    try {
      const file = NodePath.join(dir, "auth.json");
      expect(await nodeAuthFileSystem.stat(file)).toBeNull();
      expect(await nodeAuthFileSystem.readText(file)).toBeNull();

      NodeFS.writeFileSync(file, "{}");
      expect(await nodeAuthFileSystem.stat(file)).toMatchObject({ size: 2 });
      expect(await nodeAuthFileSystem.readText(file)).toBe("{}");

      // A directory is not a readable credential file, and must not read as missing.
      await expect(nodeAuthFileSystem.readText(dir)).rejects.toThrow();
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("warm session credential verification", () => {
  const snapshot = (status: ProviderAuthStatus, fingerprint: string) => ({ status, fingerprint });
  const apiKey = snapshot({ provider: "claudeAgent", method: "apiKey" }, "key-1");
  const rotatedKey = snapshot({ provider: "claudeAgent", method: "apiKey" }, "key-2");
  const oauth = snapshot({ provider: "claudeAgent", method: "oauth", plan: "pro" }, "oauth-1");

  it("reuses a warm session whose credential is unchanged and eligible", () => {
    expect(
      verifyWarmSessionCredential({ ...NON_OWNER, recorded: apiKey, current: apiKey }),
    ).toEqual({ action: "reuse" });
  });

  it("recycles when the credential changed but the new one is still eligible", () => {
    expect(
      verifyWarmSessionCredential({ ...NON_OWNER, recorded: apiKey, current: rotatedKey }),
    ).toEqual({ action: "recycle", reason: "credential-changed" });
  });

  it("rejects a non-owner's turn when `claude login` replaced the credential mid-session", () => {
    const verdict = verifyWarmSessionCredential({ ...NON_OWNER, recorded: apiKey, current: oauth });
    expect(verdict).toMatchObject({
      action: "reject",
      decision: { allowed: false, reason: "personal-oauth" },
    });
  });

  it("rejects a session relinked from Personal to Shared while it holds OAuth", () => {
    // Started under `personal` on OAuth; the gate now applies and the credential is unchanged.
    expect(
      verifyWarmSessionCredential({ ...NON_OWNER, recorded: oauth, current: oauth }),
    ).toMatchObject({ action: "reject", decision: { reason: "personal-oauth" } });
    expect(
      verifyWarmSessionCredential({ ...TEAM_SANDBOX, recorded: oauth, current: oauth }),
    ).toMatchObject({ action: "reject" });
  });

  it("recycles when a blocked credential was replaced by an eligible one", () => {
    expect(verifyWarmSessionCredential({ ...NON_OWNER, recorded: oauth, current: apiKey })).toEqual(
      { action: "recycle", reason: "credential-changed" },
    );
  });

  it("recycles when the provider's credential identity changes under the same method", () => {
    const codexA = snapshot({ provider: "codex", method: "apiKey" }, "a");
    const codexB = snapshot({ provider: "codex", method: "apiKey" }, "b");
    expect(
      verifyWarmSessionCredential({ ...TEAM_SANDBOX, recorded: codexA, current: codexB }),
    ).toEqual({ action: "recycle", reason: "credential-changed" });
  });

  it("leaves owner, loopback, personal, and local sessions alone", () => {
    const unrestricted: ReadonlyArray<ProviderEligibilityContext> = [
      { ...NON_OWNER, callerUserId: "user_owner" },
      { ...NON_OWNER, isLoopback: true },
      { ...NON_OWNER, accessScope: "personal" },
      { ...NON_OWNER, accessScope: "local" },
    ];
    for (const context of unrestricted) {
      expect(verifyWarmSessionCredential({ ...context, recorded: apiKey, current: oauth })).toEqual(
        {
          action: "reuse",
        },
      );
    }
  });
});
