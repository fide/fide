// @effect-diagnostics nodeBuiltinImport:off -- Credential inspection stats and reads the provider's own auth files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/**
 * Only the environment owner (or loopback) may run turns on personal or per-seat OAuth on a
 * `Shared` environment; everyone else needs a usage-billed commercial credential. Environment API
 * keys need one on every environment (`requireCommercial`).
 * Provider ids are driver kinds (`claudeAgent`, `codex`, `antigravity`); others fail closed.
 */

export type FideAccessScope = "personal" | "local" | "shared";

/**
 * Who reads a denial: `"teammate"` is a web-client member of a `Shared` environment, `"operator"`
 * the person configuring an Environment API key, and `"external"` an outside API client, which is
 * never told the operator's subscription plan or offered web-client actions.
 */
export type ProviderDenialAudience = "teammate" | "operator" | "external";

/** `method` is `"unknown"` when the credential could not be identified. */
export interface ProviderAuthStatus {
  readonly provider: string;
  readonly method: string;
  /** Claude `subscriptionType` or Codex `planType` for OAuth logins; `null` when not reported. */
  readonly plan?: string | null;
}

export interface ProviderEligibilityContext {
  readonly accessScope: FideAccessScope;
  /** The member who linked or created the environment; `null` only for ownerless legacy links. */
  readonly ownerUserId: string | null;
  /** Verified `fideUserId` of the paired client session; `null` when there is none. */
  readonly callerUserId: string | null;
  readonly isLoopback: boolean;
  /** Holds every caller to usage-billed credentials, with no scope, loopback, or owner exemption. */
  readonly requireCommercial?: boolean | undefined;
  /** `"teammate"` when unset. */
  readonly audience?: ProviderDenialAudience | undefined;
}

export interface ProviderEligibilityInput extends ProviderEligibilityContext {
  readonly provider: string;
  readonly authStatus: ProviderAuthStatus;
}

export type ProviderBlockReason =
  | "personal-oauth"
  | "seat-oauth"
  | "oauth-unknown-plan"
  | "unknown-auth"
  | "unsupported-provider";

export type ProviderEligibilityExemption = "access-scope" | "loopback" | "owner";

export type ProviderEligibilityAllowed = {
  readonly allowed: true;
  readonly reason: ProviderEligibilityExemption | "commercial-credential";
};

export type ProviderEligibilityBlocked = {
  readonly allowed: false;
  readonly reason: ProviderBlockReason;
  /** Plan-aware text for the turn rejection, provider setup, and the model picker. */
  readonly message: string;
};

export type ProviderEligibilityDecision = ProviderEligibilityAllowed | ProviderEligibilityBlocked;

export const UNKNOWN_AUTH_METHOD = "unknown";

const CLAUDE = "claudeAgent";
const CODEX = "codex";
const ANTIGRAVITY = "antigravity";

/** The `1e` table: auth methods that bill by usage and may serve non-owners. */
const COMMERCIAL_METHODS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [CLAUDE, new Set(["apiKey", "bedrock", "vertex"])],
  [CODEX, new Set(["apiKey", "amazonBedrock", "gcp"])],
  [ANTIGRAVITY, new Set(["gemini-api-key", "agent-platform"])],
]);

const PROVIDER_LABELS: ReadonlyMap<string, string> = new Map([
  [CLAUDE, "Claude"],
  [CODEX, "Codex"],
  [ANTIGRAVITY, "Antigravity"],
]);

const COMMERCIAL_CREDENTIAL_TEXT: ReadonlyMap<string, string> = new Map([
  [CLAUDE, "an Anthropic Console API key, Amazon Bedrock, or Google Vertex AI"],
  [CODEX, "an OpenAI API key, Amazon Bedrock, or Google Vertex AI"],
  [ANTIGRAVITY, "a Gemini API key or Google Cloud Agent Platform (Vertex)"],
]);

export function providerDisplayName(provider: string): string {
  return PROVIDER_LABELS.get(provider) ?? provider;
}

/** Why the eligibility gate does not apply, or `null` when the caller is held to the table. */
export function providerEligibilityExemption(
  context: ProviderEligibilityContext,
): ProviderEligibilityExemption | null {
  if (context.requireCommercial === true) return null;
  if (context.accessScope !== "shared") return "access-scope";
  if (context.isLoopback) return "loopback";
  // An ownerless legacy link (`ownerUserId: null`) has no owner, so two nulls are not a match.
  if (context.ownerUserId !== null && context.callerUserId === context.ownerUserId) return "owner";
  return null;
}

type OAuthPlanKind = "personal" | "seat" | "unknown-plan";

interface OAuthDescription {
  readonly kind: OAuthPlanKind;
  /** Product-and-plan name such as "Claude Team"; `null` when the plan is not known. */
  readonly label: string | null;
}

const CLAUDE_PLANS: ReadonlyMap<string, { kind: OAuthPlanKind; name: string }> = new Map([
  ["free", { kind: "personal", name: "Free" }],
  ["pro", { kind: "personal", name: "Pro" }],
  ["max", { kind: "personal", name: "Max" }],
  ["max5", { kind: "personal", name: "Max" }],
  ["max5x", { kind: "personal", name: "Max" }],
  ["max20", { kind: "personal", name: "Max" }],
  ["max20x", { kind: "personal", name: "Max" }],
  ["team", { kind: "seat", name: "Team" }],
  ["enterprise", { kind: "seat", name: "Enterprise" }],
]);

const CODEX_PLANS: ReadonlyMap<string, { kind: OAuthPlanKind; name: string }> = new Map([
  ["free", { kind: "personal", name: "Free" }],
  ["go", { kind: "personal", name: "Go" }],
  ["plus", { kind: "personal", name: "Plus" }],
  ["pro", { kind: "personal", name: "Pro" }],
  ["prolite", { kind: "personal", name: "Pro" }],
  ["promax", { kind: "personal", name: "Pro" }],
  ["team", { kind: "seat", name: "Business" }],
  ["business", { kind: "seat", name: "Business" }],
  ["self_serve_business_usage_based", { kind: "seat", name: "Business" }],
  ["self_serve_business_prolite", { kind: "seat", name: "Business" }],
  ["enterprise", { kind: "seat", name: "Enterprise" }],
  ["ent26", { kind: "seat", name: "Enterprise" }],
  ["enterprise_cbp_automation", { kind: "seat", name: "Enterprise" }],
  ["enterprise_cbp_usage_based", { kind: "seat", name: "Enterprise" }],
  ["edu", { kind: "seat", name: "Edu" }],
  ["edu_plus", { kind: "seat", name: "Edu" }],
  ["edu_pro", { kind: "seat", name: "Edu" }],
]);

function normalizeClaudePlan(plan: string): string {
  return plan
    .toLowerCase()
    .replace(/[\s_-]+/g, "")
    .replace(/^claude/, "")
    .replace(/(subscription|plan)$/, "");
}

function normalizeCodexPlan(plan: string): string {
  return plan
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_");
}

function describeOAuth(status: ProviderAuthStatus): OAuthDescription {
  if (status.provider === ANTIGRAVITY) {
    return status.method === "oauth-business"
      ? { kind: "seat", label: "Gemini Enterprise" }
      : { kind: "personal", label: "Google account" };
  }
  const isClaude = status.provider === CLAUDE;
  const plan = status.plan
    ? (isClaude ? CLAUDE_PLANS : CODEX_PLANS).get(
        isClaude ? normalizeClaudePlan(status.plan) : normalizeCodexPlan(status.plan),
      )
    : undefined;
  return plan
    ? { kind: plan.kind, label: `${isClaude ? "Claude" : "ChatGPT"} ${plan.name}` }
    : { kind: "unknown-plan", label: null };
}

function isOAuthMethod(status: ProviderAuthStatus): boolean {
  switch (status.provider) {
    case CLAUDE:
      return status.method === "oauth";
    case CODEX:
      return status.method === "chatgpt";
    case ANTIGRAVITY:
      return status.method === "oauth-personal" || status.method === "oauth-business";
    default:
      return false;
  }
}

const USAGE_BILLED_TEXT =
  "a usage-billed credential (API key, Amazon Bedrock, or Google Vertex AI)";

function blockReason(status: ProviderAuthStatus): ProviderBlockReason {
  if (!COMMERCIAL_CREDENTIAL_TEXT.has(status.provider)) return "unsupported-provider";
  if (!isOAuthMethod(status)) return "unknown-auth";
  switch (describeOAuth(status).kind) {
    case "personal":
      return "personal-oauth";
    case "seat":
      return "seat-oauth";
    case "unknown-plan":
      return "oauth-unknown-plan";
  }
}

function oauthLogin(status: ProviderAuthStatus): string {
  const { label } = describeOAuth(status);
  return label ? `${label} login` : "subscription login";
}

function teammateMessage(
  context: ProviderEligibilityContext,
  status: ProviderAuthStatus,
  reason: ProviderBlockReason,
): string {
  const name = providerDisplayName(status.provider);
  const credentials = COMMERCIAL_CREDENTIAL_TEXT.get(status.provider);
  const hasOwner = context.ownerUserId !== null;
  const headline = {
    "unsupported-provider": `Fide can't yet verify how ${name} is billed on shared environments, so it can't run turns for teammates here.`,
    "personal-oauth": `${name} is signed in with a personal ${oauthLogin(status)} on this shared environment. Personal subscriptions can't be shared with teammates.`,
    "seat-oauth": `${name} is signed in with a per-user ${oauthLogin(status)} on this shared environment. Per-user seats are licensed to one person, so teammates can't send through them.`,
    "oauth-unknown-plan": `${name} is signed in with a ${oauthLogin(status)} on this shared environment. Subscription logins can't be shared with teammates.`,
    "unknown-auth": `Fide can't verify how ${name} is signed in on this shared environment, and only usage-billed credentials may run turns for teammates.`,
  }[reason];
  const connect = credentials
    ? `To send directly, ${hasOwner ? "the environment owner" : "a workspace admin"} needs to connect ${credentials}. `
    : "";
  const alternatives = hasOwner
    ? "Otherwise suggest a message for the owner to send, or hand this thread off to your own environment."
    : "Otherwise hand this thread off to your own environment.";
  return `${headline} ${connect}${alternatives}`;
}

/** For the person configuring an Environment API key: names the plan, since it is their own. */
function operatorMessage(status: ProviderAuthStatus, reason: ProviderBlockReason): string {
  const name = providerDisplayName(status.provider);
  const credentials = COMMERCIAL_CREDENTIAL_TEXT.get(status.provider);
  const headline = {
    "unsupported-provider": `Fide can't yet verify how ${name} is billed.`,
    "personal-oauth": `${name} is signed in with a personal ${oauthLogin(status)}.`,
    "seat-oauth": `${name} is signed in with a per-user ${oauthLogin(status)}.`,
    "oauth-unknown-plan": `${name} is signed in with a ${oauthLogin(status)}.`,
    "unknown-auth": `Fide can't verify how ${name} is signed in.`,
  }[reason];
  const connect = credentials
    ? ` Connect ${credentials} to use ${name} with Environment API keys.`
    : " Choose a provider that has one.";
  return `${headline} Environment API keys require ${USAGE_BILLED_TEXT}.${connect}`;
}

/** For an outside API client: says what is needed without describing the operator's account. */
function externalMessage(status: ProviderAuthStatus): string {
  const name = providerDisplayName(status.provider);
  const credentials = COMMERCIAL_CREDENTIAL_TEXT.get(status.provider) ?? USAGE_BILLED_TEXT;
  return `This environment's ${name} credential can't run turns for external clients, which need ${credentials}. Ask the environment owner to connect one.`;
}

function blockedDecision(
  context: ProviderEligibilityContext,
  status: ProviderAuthStatus,
): ProviderEligibilityBlocked {
  const reason = blockReason(status);
  const audience = context.audience ?? "teammate";
  const message =
    audience === "external"
      ? externalMessage(status)
      : audience === "operator"
        ? operatorMessage(status, reason)
        : teammateMessage(context, status, reason);
  return { allowed: false, reason, message };
}

export function evaluateProviderEligibility(
  input: ProviderEligibilityInput,
): ProviderEligibilityDecision {
  const exemption = providerEligibilityExemption(input);
  if (exemption !== null) return { allowed: true, reason: exemption };

  const { authStatus } = input;
  // The status names its own provider, so a stale status can never vouch for another provider.
  if (authStatus.provider !== input.provider) {
    return blockedDecision(input, { provider: input.provider, method: UNKNOWN_AUTH_METHOD });
  }
  if (COMMERCIAL_METHODS.get(input.provider)?.has(authStatus.method) === true) {
    return { allowed: true, reason: "commercial-credential" };
  }
  return blockedDecision(input, authStatus);
}

export interface AuthFileSystem {
  /** `null` when the file does not exist; other failures throw. */
  readonly stat: (path: string) => Promise<{ mtimeMs: number; size: number } | null>;
  readonly readText: (path: string) => Promise<string | null>;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export const nodeAuthFileSystem: AuthFileSystem = {
  stat: async (path) => {
    try {
      const { mtimeMs, size } = await NodeFSP.stat(path);
      return { mtimeMs, size };
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  },
  readText: async (path) => {
    try {
      return await NodeFSP.readFile(path, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  },
};

export interface InspectProviderAuthInput {
  readonly provider: string;
  /** The environment the provider session runs with, not necessarily `process.env`. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory: string;
  /** Antigravity's configured `authMethod` from provider settings; it selects the credential. */
  readonly configuredAuthMethod?: string | undefined;
}

/** `fingerprint` changes whenever any input the status was derived from changes. */
export interface ProviderAuthSnapshot {
  readonly status: ProviderAuthStatus;
  readonly fingerprint: string;
}

interface AuthDerivation {
  readonly status: ProviderAuthStatus;
  /** When set, replaces the default file-stat fingerprint so unrelated config churn won't recycle warm sessions. */
  readonly fingerprintParts?: ReadonlyArray<unknown>;
}

interface AuthSource {
  readonly cacheKey: string;
  readonly envKeys: ReadonlyArray<string>;
  readonly files: ReadonlyArray<string>;
  readonly extra: string;
  readonly derive: (
    env: Readonly<Record<string, string | undefined>>,
    files: ReadonlyMap<string, string | null>,
    stats: ReadonlyArray<{ mtimeMs: number; size: number } | null>,
  ) => AuthDerivation;
}

const CLAUDE_AUTH_ENV_KEYS = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

const CLAUDE_ENV_KEYS = ["CLAUDE_CONFIG_DIR", ...CLAUDE_AUTH_ENV_KEYS];

const CODEX_ENV_KEYS = ["CODEX_HOME", "CODEX_API_KEY"];

function envValue(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function envFlag(env: Readonly<Record<string, string | undefined>>, key: string): boolean {
  return /^(1|true|yes|on)$/i.test(envValue(env, key) ?? "");
}

function parseJsonObject(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // A half-written or corrupt credential file identifies nothing, so the status is unknown.
    return null;
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function mergeClaudeSettingsEnv(
  env: Readonly<Record<string, string | undefined>>,
  settingsText: string | null | undefined,
): Readonly<Record<string, string | undefined>> {
  const settingsEnv = parseJsonObject(settingsText)?.env;
  if (typeof settingsEnv !== "object" || settingsEnv === null || Array.isArray(settingsEnv)) {
    return env;
  }
  const merged: Record<string, string | undefined> = { ...env };
  for (const key of CLAUDE_AUTH_ENV_KEYS) {
    const value = (settingsEnv as Record<string, unknown>)[key];
    if (typeof value === "string") merged[key] = value;
  }
  return merged;
}

function claudeSource(input: InspectProviderAuthInput): AuthSource {
  const explicitConfigDir = envValue(input.environment, "CLAUDE_CONFIG_DIR");
  const configDir = explicitConfigDir ?? NodePath.join(input.homeDirectory, ".claude");
  const credentialsPath = NodePath.join(configDir, ".credentials.json");
  // Claude Code stores `primaryApiKey` (from `claude auth login --console`) in `~/.claude.json`
  // when `CLAUDE_CONFIG_DIR` is unset, or `<CLAUDE_CONFIG_DIR>/.claude.json` when it is set.
  const accountConfigPath = explicitConfigDir
    ? NodePath.join(explicitConfigDir, ".claude.json")
    : NodePath.join(input.homeDirectory, ".claude.json");
  const settingsPath = NodePath.join(configDir, "settings.json");
  return {
    cacheKey: `${CLAUDE}\0${configDir}\0${accountConfigPath}`,
    envKeys: CLAUDE_ENV_KEYS,
    files: [credentialsPath, accountConfigPath, settingsPath],
    extra: "",
    derive: (env, files, stats) => {
      const effectiveEnv = mergeClaudeSettingsEnv(env, files.get(settingsPath));
      const primaryApiKey = nonEmptyString(
        parseJsonObject(files.get(accountConfigPath))?.primaryApiKey,
      );
      const fingerprintParts: ReadonlyArray<unknown> = [
        CLAUDE,
        explicitConfigDir ?? null,
        ...CLAUDE_AUTH_ENV_KEYS.map((key) => envValue(effectiveEnv, key) ?? null),
        primaryApiKey,
        [credentialsPath, stats[0] ?? null],
      ];
      const result = (method: string, plan?: string | null): AuthDerivation => ({
        status: {
          provider: CLAUDE,
          method,
          ...(plan !== undefined ? { plan } : {}),
        },
        fingerprintParts,
      });
      // Claude Code's own precedence: cloud provider, API env vars, OAuth env token,
      // Console `/login managed key` (`primaryApiKey` in `.claude.json`), then `.credentials.json`.
      if (envFlag(effectiveEnv, "CLAUDE_CODE_USE_BEDROCK")) return result("bedrock");
      if (envFlag(effectiveEnv, "CLAUDE_CODE_USE_VERTEX")) return result("vertex");
      if (
        envValue(effectiveEnv, "ANTHROPIC_AUTH_TOKEN") ||
        envValue(effectiveEnv, "ANTHROPIC_API_KEY")
      ) {
        return result("apiKey");
      }
      if (envValue(effectiveEnv, "CLAUDE_CODE_OAUTH_TOKEN")) return result("oauth", null);
      if (primaryApiKey !== null) return result("apiKey");
      const oauth = parseJsonObject(files.get(credentialsPath))?.claudeAiOauth;
      if (typeof oauth === "object" && oauth !== null) {
        return result("oauth", nonEmptyString((oauth as Record<string, unknown>).subscriptionType));
      }
      return result(UNKNOWN_AUTH_METHOD);
    },
  };
}

function codexPlanFromIdToken(idToken: unknown): string | null {
  const segment = typeof idToken === "string" ? idToken.split(".")[1] : undefined;
  if (!segment) return null;
  const claims = parseJsonObject(Buffer.from(segment, "base64url").toString("utf8"));
  const auth = claims?.["https://api.openai.com/auth"];
  return typeof auth === "object" && auth !== null
    ? nonEmptyString((auth as Record<string, unknown>).chatgpt_plan_type)
    : null;
}

/** Top-level `model_provider` only; keys under a `[table]` belong to something else. */
function codexTopLevelModelProvider(configToml: string | null | undefined): string | null {
  if (!configToml) return null;
  const topLevel = configToml.split(/^\s*\[/m)[0] ?? "";
  const match = /^\s*model_provider\s*=\s*["']([^"']+)["']/m.exec(topLevel);
  return match?.[1] ?? null;
}

function codexSource(input: InspectProviderAuthInput): AuthSource {
  const codexHome =
    envValue(input.environment, "CODEX_HOME") ?? NodePath.join(input.homeDirectory, ".codex");
  const authPath = NodePath.join(codexHome, "auth.json");
  const configPath = NodePath.join(codexHome, "config.toml");
  return {
    cacheKey: `${CODEX}\0${codexHome}`,
    envKeys: CODEX_ENV_KEYS,
    files: [authPath, configPath],
    extra: "",
    derive: (env, files) => {
      const result = (method: string, plan?: string | null): AuthDerivation => ({
        status: {
          provider: CODEX,
          method,
          ...(plan !== undefined ? { plan } : {}),
        },
      });
      const modelProvider = codexTopLevelModelProvider(files.get(configPath));
      if (modelProvider === "amazon-bedrock") return result("amazonBedrock");
      if (modelProvider === "gcp") return result("gcp");
      if (envValue(env, "CODEX_API_KEY")) return result("apiKey");
      const auth = parseJsonObject(files.get(authPath));
      if (auth === null) return result(UNKNOWN_AUTH_METHOD);
      const mode = nonEmptyString(auth.auth_mode)?.toLowerCase();
      const tokens = auth.tokens;
      const chatgpt = typeof tokens === "object" && tokens !== null;
      const apiKey = nonEmptyString(auth.OPENAI_API_KEY) !== null;
      if (mode === "apikey" || (mode === undefined && !chatgpt && apiKey)) return result("apiKey");
      if (mode === "chatgpt" || mode === "chatgptauthtokens" || (mode === undefined && chatgpt)) {
        return result(
          "chatgpt",
          codexPlanFromIdToken((tokens as Record<string, unknown>).id_token),
        );
      }
      return result(UNKNOWN_AUTH_METHOD);
    },
  };
}

function antigravitySource(input: InspectProviderAuthInput): AuthSource {
  const method = input.configuredAuthMethod?.trim() ?? "";
  return {
    cacheKey: `${ANTIGRAVITY}\0${method}`,
    envKeys: [],
    files: [],
    extra: method,
    derive: () => ({
      status: {
        provider: ANTIGRAVITY,
        method: ["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"].includes(
          method,
        )
          ? method
          : UNKNOWN_AUTH_METHOD,
      },
    }),
  };
}

function authSource(input: InspectProviderAuthInput): AuthSource | null {
  switch (input.provider) {
    case CLAUDE:
      return claudeSource(input);
    case CODEX:
      return codexSource(input);
    case ANTIGRAVITY:
      return antigravitySource(input);
    default:
      return null;
  }
}

/**
 * Identifies the credential a provider will use without spawning a process or calling a network
 * service. Env vars are hashed, never stored; files are stat'ed per call and re-read only when
 * their mtime or size changes. Non-ENOENT failures throw, and a throw means "not eligible".
 * Undetected setups (macOS Keychain, `apiKeyHelper`) read as `unknown` and are blocked.
 */
export function createProviderAuthInspector(options?: { readonly fileSystem?: AuthFileSystem }) {
  const fileSystem = options?.fileSystem ?? nodeAuthFileSystem;
  const cache = new Map<
    string,
    { readonly inputKey: string; readonly snapshot: ProviderAuthSnapshot }
  >();

  const inspect = async (input: InspectProviderAuthInput): Promise<ProviderAuthSnapshot> => {
    const source = authSource(input);
    if (source === null) {
      const status = { provider: input.provider, method: UNKNOWN_AUTH_METHOD };
      return { status, fingerprint: fingerprintOf([input.provider, "unsupported"]) };
    }
    const stats = await Promise.all(source.files.map((file) => fileSystem.stat(file)));
    const inputKey = fingerprintOf([
      input.provider,
      source.extra,
      ...source.envKeys.map((key) => envValue(input.environment, key) ?? null),
      ...source.files.map((file, index) => [file, stats[index] ?? null]),
    ]);
    const cached = cache.get(source.cacheKey);
    if (cached?.inputKey === inputKey) return cached.snapshot;

    const contents = new Map<string, string | null>();
    await Promise.all(
      source.files.map(async (file, index) => {
        contents.set(file, stats[index] ? await fileSystem.readText(file) : null);
      }),
    );
    const derived = source.derive(input.environment, contents, stats);
    const snapshot: ProviderAuthSnapshot = {
      status: derived.status,
      fingerprint: derived.fingerprintParts ? fingerprintOf(derived.fingerprintParts) : inputKey,
    };
    cache.set(source.cacheKey, { inputKey, snapshot });
    return snapshot;
  };

  return { inspect };
}

export type ProviderAuthInspector = ReturnType<typeof createProviderAuthInspector>;

function fingerprintOf(parts: ReadonlyArray<unknown>): string {
  return NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export type WarmSessionVerdict =
  | { readonly action: "reuse" }
  /** The turn cannot run on the current credential; tear the session down and reject the turn. */
  | { readonly action: "reject"; readonly decision: ProviderEligibilityBlocked }
  /** The session holds a credential that no longer matches; start a fresh one before the turn. */
  | { readonly action: "recycle"; readonly reason: "credential-changed" };

/**
 * Compares the credential a warm or resumed session started with (`recorded`) against what the
 * provider would use now (`current`). The session's in-memory credential is the recorded one, so
 * any difference recycles it, and a blocked current credential rejects the turn.
 */
export function verifyWarmSessionCredential(
  input: ProviderEligibilityContext & {
    readonly recorded: ProviderAuthSnapshot;
    readonly current: ProviderAuthSnapshot;
  },
): WarmSessionVerdict {
  if (providerEligibilityExemption(input) !== null) return { action: "reuse" };
  const decision = evaluateProviderEligibility({
    ...input,
    provider: input.current.status.provider,
    authStatus: input.current.status,
  });
  if (!decision.allowed) return { action: "reject", decision };
  return input.recorded.fingerprint === input.current.fingerprint
    ? { action: "reuse" }
    : { action: "recycle", reason: "credential-changed" };
}
