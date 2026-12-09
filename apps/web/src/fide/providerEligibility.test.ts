import {
  ProviderDriverKind,
  ProviderInstanceId,
  type FideProviderEligibilityResult,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isOAuthSignInDisabled,
  oauthSignInNotice,
  providerBlockMessage,
  SHARED_ENVIRONMENT_CREDENTIALS_NOTICE,
  UNRESTRICTED_ELIGIBILITY,
  withProviderBlock,
  type FideProviderEligibilityState,
} from "./providerEligibility";

const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");
const BLOCKED = "Claude Pro login runs on the owner's personal plan. Use an API key.";

const result = (
  restricted: boolean,
  providers: FideProviderEligibilityResult["providers"],
): FideProviderEligibilityState => ({
  status: "loaded",
  result: {
    accessScope: restricted ? "shared" : "personal",
    restricted,
    hasOwner: true,
    providers,
  },
});

const restricted = result(true, [
  {
    instanceId: claude,
    driver: ProviderDriverKind.make("claudeAgent"),
    allowed: false,
    reason: "personal-oauth",
    message: BLOCKED,
  },
  {
    instanceId: codex,
    driver: ProviderDriverKind.make("codex"),
    allowed: true,
  },
]);
const owner = result(false, [
  { instanceId: claude, driver: ProviderDriverKind.make("claudeAgent"), allowed: true },
]);

describe("isOAuthSignInDisabled", () => {
  it("leaves sign-in on for stock servers and owners", () => {
    expect(isOAuthSignInDisabled(UNRESTRICTED_ELIGIBILITY)).toBe(false);
    expect(isOAuthSignInDisabled(owner)).toBe(false);
  });

  it("turns sign-in off when restricted, loading, or unknown", () => {
    expect(isOAuthSignInDisabled(restricted)).toBe(true);
    expect(isOAuthSignInDisabled({ status: "loading" })).toBe(true);
    expect(isOAuthSignInDisabled({ status: "error", message: "offline" })).toBe(true);
  });
});

describe("providerBlockMessage", () => {
  it("returns the server's message for a blocked instance", () => {
    expect(providerBlockMessage(restricted, claude)).toBe(BLOCKED);
  });

  it("returns null for allowed or unknown instances", () => {
    expect(providerBlockMessage(restricted, codex)).toBeNull();
    expect(providerBlockMessage(restricted, ProviderInstanceId.make("other"))).toBeNull();
  });

  it("returns null when not restricted or not known", () => {
    expect(providerBlockMessage(owner, claude)).toBeNull();
    expect(providerBlockMessage(UNRESTRICTED_ELIGIBILITY, claude)).toBeNull();
    expect(providerBlockMessage({ status: "loading" }, claude)).toBeNull();
  });

  it("falls back to the shared-environment note when the server sent no message", () => {
    const state = result(true, [
      {
        instanceId: claude,
        driver: ProviderDriverKind.make("claudeAgent"),
        allowed: false,
        reason: "unknown-auth",
      },
    ]);
    expect(providerBlockMessage(state, claude)).toBe(SHARED_ENVIRONMENT_CREDENTIALS_NOTICE);
  });
});

describe("oauthSignInNotice", () => {
  it("is null where sign-in is offered", () => {
    expect(oauthSignInNotice(UNRESTRICTED_ELIGIBILITY, claude)).toBeNull();
    expect(oauthSignInNotice(owner, claude)).toBeNull();
  });

  it("explains a blocked instance with the server's message", () => {
    expect(oauthSignInNotice(restricted, claude)).toBe(BLOCKED);
  });

  it("explains an allowed instance with the shared-environment note", () => {
    expect(oauthSignInNotice(restricted, codex)).toBe(SHARED_ENVIRONMENT_CREDENTIALS_NOTICE);
  });

  it("states loading and failures instead of offering sign-in", () => {
    expect(oauthSignInNotice({ status: "loading" }, claude)).toContain("Checking");
    expect(oauthSignInNotice({ status: "error", message: "offline" }, claude)).toBe(
      "Could not check provider access: offline",
    );
  });
});

describe("withProviderBlock", () => {
  const existing = (_: ProviderInstanceId, model: string) =>
    model === "locked" ? "Start a new thread." : null;

  it("passes the existing reason through when nothing is restricted", () => {
    expect(withProviderBlock(owner, existing)).toBe(existing);
    expect(withProviderBlock({ status: "loading" }, existing)).toBe(existing);
  });

  it("puts the provider block ahead of the existing reason", () => {
    const reason = withProviderBlock(restricted, existing);
    expect(reason(claude, "locked")).toBe(BLOCKED);
    expect(reason(claude, "sonnet")).toBe(BLOCKED);
    expect(reason(codex, "locked")).toBe("Start a new thread.");
    expect(reason(codex, "gpt")).toBeNull();
  });
});
