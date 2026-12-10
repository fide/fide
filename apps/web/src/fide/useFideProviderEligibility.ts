import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";

import { UNRESTRICTED_ELIGIBILITY, type FideProviderEligibilityState } from "./providerEligibility";

/** Reloads when the environment's config changes, since provider credentials and settings live there. */
const providerEligibility = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-providers:eligibility",
  tag: WS_METHODS.fideProvidersEligibility,
  refreshTrigger: ({ environmentId }) => serverEnvironment.configValueAtom(environmentId),
  idleTtlMs: 60_000,
});

/**
 * Whether the selected environment restricts provider sign-in and turns to usage-billed
 * credentials. `commercialOnly` asks for the rules Environment API keys run under, which apply
 * even to the environment owner. Stock T3 servers have no such rules and are never queried.
 */
export function useFideProviderEligibility(
  environmentId: EnvironmentId | null,
  options?: { readonly commercialOnly?: boolean },
): FideProviderEligibilityState {
  const isFideServer = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.fideServer === true,
  );
  const query = useEnvironmentQuery(
    environmentId !== null && isFideServer
      ? providerEligibility({
          environmentId,
          input: options?.commercialOnly === true ? { commercialOnly: true } : {},
        })
      : null,
    useMessages(),
  );
  if (environmentId === null || !isFideServer) return UNRESTRICTED_ELIGIBILITY;
  if (query.data !== null) return { status: "loaded", result: query.data };
  if (query.error !== null) return { status: "error", message: query.error };
  return { status: "loading" };
}
