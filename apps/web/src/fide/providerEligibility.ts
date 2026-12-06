import type { FideProviderEligibilityResult, ProviderInstanceId } from "@t3tools/contracts";

/**
 * What this client knows about a Fide server's provider eligibility. `unrestricted` also covers
 * stock T3 servers and no selected environment, which have no eligibility rules to show.
 */
export type FideProviderEligibilityState =
  | { readonly status: "unrestricted" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "loaded"; readonly result: FideProviderEligibilityResult };

export const UNRESTRICTED_ELIGIBILITY: FideProviderEligibilityState = { status: "unrestricted" };

export const SHARED_ENVIRONMENT_CREDENTIALS_NOTICE =
  "This environment is shared. Only usage-billed credentials (API key, Amazon Bedrock, or Google Vertex AI) can run turns for teammates, and subscription sign-in belongs to the environment owner.";

/** Subscription sign-in is off: the environment is shared, or its access is not known yet. */
export function isOAuthSignInDisabled(state: FideProviderEligibilityState): boolean {
  switch (state.status) {
    case "unrestricted":
      return false;
    case "loading":
    case "error":
      return true;
    case "loaded":
      return state.result.restricted;
  }
}

/**
 * The server's plan-aware text for a provider instance that cannot run turns, or `null` when it can
 * (or when the environment is not restricted). Uncertainty yields `null`: the server still rejects
 * a disallowed turn with the same text.
 */
export function providerBlockMessage(
  state: FideProviderEligibilityState,
  instanceId: ProviderInstanceId,
): string | null {
  if (state.status !== "loaded" || !state.result.restricted) return null;
  const entry = state.result.providers.find((provider) => provider.instanceId === instanceId);
  if (entry === undefined || entry.allowed) return null;
  return entry.message ?? SHARED_ENVIRONMENT_CREDENTIALS_NOTICE;
}

/** Why subscription sign-in is unavailable for an instance, or `null` when it is offered. */
export function oauthSignInNotice(
  state: FideProviderEligibilityState,
  instanceId: ProviderInstanceId,
): string | null {
  switch (state.status) {
    case "unrestricted":
      return null;
    case "loading":
      return "Checking whether this environment allows subscription sign-in…";
    case "error":
      return `Could not check provider access: ${state.message}`;
    case "loaded":
      return state.result.restricted
        ? (providerBlockMessage(state, instanceId) ?? SHARED_ENVIRONMENT_CREDENTIALS_NOTICE)
        : null;
  }
}

/** Layers the shared-environment block over the picker's existing reason for disabling a model. */
export function withProviderBlock(
  state: FideProviderEligibilityState,
  existing: (instanceId: ProviderInstanceId, model: string) => string | null,
): (instanceId: ProviderInstanceId, model: string) => string | null {
  if (state.status !== "loaded" || !state.result.restricted) return existing;
  return (instanceId, model) =>
    providerBlockMessage(state, instanceId) ?? existing(instanceId, model);
}
