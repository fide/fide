import {
  FideClientError,
  WS_METHODS,
  managedRuntimeModeDenial,
  type FideCreateEnvironmentApiKeyInput,
  type FideProjectA2ACard,
  type FideRemoveA2ACardInput,
  type FideRevokeEnvironmentApiKeyInput,
  type FideUpdateEnvironmentApiKeyInput,
  type ManagedPolicySummary,
  type OrchestrationProjectShell,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ProjectStoreV2Error } from "../../orchestration-v2/ProjectStore.ts";
import type { OAuthAudienceStore } from "../auth/OAuthAudienceStore.ts";
import type { ClientAccessStore, ClientAccessStoreError } from "./ClientAccessStore.ts";

/** What the `fide.client.*` handlers read from the local server. */
export interface ClientAccessRpcContext {
  readonly activeProjects: Effect.Effect<
    ReadonlyArray<OrchestrationProjectShell>,
    ProjectStoreV2Error
  >;
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  /**
   * Why Environment API keys can't run turns on `instanceId` (they need a usage-billed
   * credential), worded for the key's operator; undefined when they can.
   */
  readonly commercialDenial: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<string | undefined, FideClientError>;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly audienceStore?: OAuthAudienceStore["Service"] | undefined;
}

/** Validates and deduplicates browser CORS origins (exact `http://` or `https://` origin). */
export const normalizeAllowedOrigins = (
  origins: ReadonlyArray<string>,
):
  | { readonly ok: true; readonly origins: ReadonlyArray<string> }
  | { readonly ok: false; readonly problem: string } => {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of origins) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return {
        ok: false,
        problem: `Allowed origin "${trimmed}" is not a valid URL. Use an origin like https://app.example.com or http://localhost:5173.`,
      };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        problem: `Allowed origin "${trimmed}" must use http:// or https://.`,
      };
    }
    if (
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== "" ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return {
        ok: false,
        problem: `Allowed origin "${trimmed}" must be an origin only (no path, query, or fragment), such as ${parsed.origin}.`,
      };
    }
    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin);
      normalized.push(parsed.origin);
    }
  }
  return { ok: true, origins: normalized };
};

/**
 * Why a key cannot run turns with these settings, or undefined when it can. A key with no model
 * override takes each project's default model, which is checked when a thread starts.
 */
const keyModelProblem = (input: {
  readonly settings: FideCreateEnvironmentApiKeyInput;
  readonly providers: ReadonlyArray<ServerProvider>;
}): string | undefined => {
  const { settings } = input;
  if (settings.modelSelection === undefined) return undefined;
  const provider = input.providers.find(
    (candidate) => candidate.instanceId === settings.modelSelection?.instanceId,
  );
  if (provider === undefined) {
    return `The model provider (${settings.modelSelection.instanceId}) is not set up on this environment; choose another model.`;
  }
  const supported = provider.supportedRuntimeModes;
  if (
    settings.accessLevel !== "read-only" &&
    supported !== undefined &&
    supported.length > 0 &&
    !supported.includes(settings.accessLevel)
  ) {
    return `${provider.displayName ?? provider.instanceId} does not support the ${settings.accessLevel} access level; choose one of ${supported.join(", ")}.`;
  }
  return undefined;
};

const toRpcError = (error: ClientAccessStoreError) =>
  new FideClientError({ message: error.message });

/** Handlers for the `fide.client.*` RPCs; ws.ts spreads them into its handler map. */
export const makeClientAccessRpcHandlers = (
  store: ClientAccessStore["Service"],
  context: ClientAccessRpcContext,
) => {
  const activeProjects = context.activeProjects.pipe(
    Effect.mapError(
      (cause) =>
        new FideClientError({ message: `Could not read registered projects: ${cause.message}` }),
    ),
  );
  const activeProject = Effect.fn("ClientAccessRpc.activeProject")(function* (
    projectId: ProjectId,
  ) {
    const projects = yield* activeProjects;
    return yield* Effect.fromOption(
      Option.fromNullishOr(projects.find((project) => project.id === projectId)),
    ).pipe(
      Effect.mapError(
        () =>
          new FideClientError({
            message: `Project ${projectId} does not exist on this environment.`,
          }),
      ),
    );
  });

  /** Checks a key's settings against this environment and normalizes its allowed origins. */
  const validatedKeySettings = Effect.fn("ClientAccessRpc.validatedKeySettings")(function* <
    Settings extends FideCreateEnvironmentApiKeyInput,
  >(input: Settings) {
    if (input.scope.kind === "projects") {
      for (const projectId of input.scope.projectIds) {
        yield* activeProject(projectId);
      }
    }
    const originsCheck = normalizeAllowedOrigins(input.allowedOrigins);
    if (!originsCheck.ok) {
      return yield* new FideClientError({ message: originsCheck.problem });
    }
    if (input.accessLevel !== "read-only") {
      const denial = managedRuntimeModeDenial(context.managedPolicy, input.accessLevel);
      if (denial !== undefined) {
        return yield* new FideClientError({ message: denial });
      }
    }
    const problem = keyModelProblem({ settings: input, providers: yield* context.getProviders });
    if (problem !== undefined) return yield* new FideClientError({ message: problem });
    // Without an override a key takes each project's default model, checked when a turn starts.
    // Disabling a key stays allowed even if its saved override's provider became ineligible.
    const disabling = "enabled" in input && input.enabled === false;
    if (input.modelSelection !== undefined && !disabling) {
      const denial = yield* context.commercialDenial(input.modelSelection.instanceId);
      if (denial !== undefined) return yield* new FideClientError({ message: denial });
    }
    return { ...input, allowedOrigins: originsCheck.origins };
  });

  return {
    [WS_METHODS.fideClientList]: Effect.fn("ClientAccessRpc.list")(function* (_input: unknown) {
      const projects = yield* activeProjects;
      const activeIds = projects.map((project) => project.id);
      yield* store.retainProjects(activeIds).pipe(Effect.mapError(toRpcError));
      const base = yield* store.list().pipe(Effect.mapError(toRpcError));
      if (context.audienceStore === undefined) return base;
      yield* context.audienceStore
        .retainProjects(activeIds)
        .pipe(Effect.mapError((cause) => new FideClientError({ message: cause.problem })));
      const grants = yield* context.audienceStore
        .list()
        .pipe(Effect.mapError((cause) => new FideClientError({ message: cause.problem })));
      return {
        ...base,
        oauthGrants: grants.map((grant) => ({
          sessionId: grant.sessionId,
          protocol: grant.audience.kind,
          projectIds: grant.projectIds,
        })),
      };
    }),
    [WS_METHODS.fideA2aConfigure]: Effect.fn("ClientAccessRpc.configureA2A")(function* (
      input: FideProjectA2ACard,
    ) {
      yield* activeProject(input.projectId);
      return yield* store.configureA2ACard(input).pipe(Effect.mapError(toRpcError));
    }),
    [WS_METHODS.fideA2aRemove]: (input: FideRemoveA2ACardInput) =>
      store.removeA2ACard(input).pipe(Effect.mapError(toRpcError)),
    [WS_METHODS.fideEnvironmentApiKeyCreate]: Effect.fn("ClientAccessRpc.createKey")(function* (
      input: FideCreateEnvironmentApiKeyInput,
    ) {
      const settings = yield* validatedKeySettings(input);
      return yield* store.createKey(settings).pipe(Effect.mapError(toRpcError));
    }),
    [WS_METHODS.fideEnvironmentApiKeyUpdate]: Effect.fn("ClientAccessRpc.updateKey")(function* (
      input: FideUpdateEnvironmentApiKeyInput,
    ) {
      const settings = yield* validatedKeySettings(input);
      return yield* store.updateKey(settings).pipe(Effect.mapError(toRpcError));
    }),
    [WS_METHODS.fideEnvironmentApiKeyRevoke]: (input: FideRevokeEnvironmentApiKeyInput) =>
      store.revokeKey(input).pipe(Effect.mapError(toRpcError)),
  };
};
