import {
  FideClientError,
  WS_METHODS,
  managedRuntimeModeDenial,
  type FideClientConfigureInput,
  type FideCreateEnvironmentApiKeyInput,
  type FideRevokeEnvironmentApiKeyInput,
  type FideUpdateEnvironmentApiKeyInput,
  type ManagedPolicySummary,
  type OrchestrationProjectShell,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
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
  readonly getSettings: Effect.Effect<ServerSettings, { readonly message: string }>;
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
 * Why an enabled endpoint could not run turns with these settings, or undefined when it can.
 * Disabled settings are always accepted (after origin validation), so an operator can save a draft or switch one off.
 */
const settingsProblem = (input: {
  readonly settings: FideClientConfigureInput;
  readonly project: OrchestrationProjectShell;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly serverSettings: ServerSettings;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly audienceStore?: OAuthAudienceStore["Service"] | undefined;
}): string | undefined => {
  const { settings, project } = input;
  if (!settings.enabled) return undefined;
  const model =
    settings.modelSelection ??
    resolveProjectSettings(input.serverSettings, project.id, project).settings
      .defaultModelSelection;
  if (model === null) {
    return `Project "${project.title}" has no default model; set one on the project or choose a model for the Client API.`;
  }
  const provider = input.providers.find((candidate) => candidate.instanceId === model.instanceId);
  if (provider === undefined) {
    return `The project's model provider (${model.instanceId}) is not set up on this environment; choose another model.`;
  }
  const supported = provider.supportedRuntimeModes;
  // Turns would otherwise silently fall back to approval-required (RuntimePolicy.providerRuntimeMode).
  if (
    supported !== undefined &&
    supported.length > 0 &&
    !supported.includes(settings.runtimeMode)
  ) {
    return `${provider.displayName ?? provider.instanceId} does not support the ${settings.runtimeMode} runtime mode; choose one of ${supported.join(", ")}.`;
  }
  return managedRuntimeModeDenial(input.managedPolicy, settings.runtimeMode);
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
    [WS_METHODS.fideClientConfigure]: Effect.fn("ClientAccessRpc.configure")(function* (
      input: FideClientConfigureInput,
    ) {
      const project = yield* activeProject(input.projectId);
      const originsCheck = normalizeAllowedOrigins(input.allowedOrigins);
      if (!originsCheck.ok) {
        return yield* new FideClientError({ message: originsCheck.problem });
      }
      const normalizedInput: FideClientConfigureInput = {
        ...input,
        allowedOrigins: originsCheck.origins,
      };
      const problem = settingsProblem({
        settings: normalizedInput,
        project,
        providers: yield* context.getProviders,
        serverSettings: yield* context.getSettings.pipe(
          Effect.mapError(
            (cause) =>
              new FideClientError({
                message: `Could not read server settings: ${cause.message}`,
              }),
          ),
        ),
        managedPolicy: context.managedPolicy,
      });
      if (problem !== undefined) return yield* new FideClientError({ message: problem });
      return yield* store.configure(normalizedInput).pipe(Effect.mapError(toRpcError));
    }),
    [WS_METHODS.fideEnvironmentApiKeyCreate]: Effect.fn("ClientAccessRpc.createKey")(function* (
      input: FideCreateEnvironmentApiKeyInput,
    ) {
      if (input.scope.kind === "projects") {
        for (const projectId of input.scope.projectIds) {
          yield* activeProject(projectId);
        }
      }
      if (input.accessLevel !== "read-only") {
        const denial = managedRuntimeModeDenial(context.managedPolicy, input.accessLevel);
        if (denial !== undefined) {
          return yield* new FideClientError({ message: denial });
        }
      }
      return yield* store.createKey(input).pipe(Effect.mapError(toRpcError));
    }),
    [WS_METHODS.fideEnvironmentApiKeyUpdate]: Effect.fn("ClientAccessRpc.updateKey")(function* (
      input: FideUpdateEnvironmentApiKeyInput,
    ) {
      if (input.scope.kind === "projects") {
        for (const projectId of input.scope.projectIds) {
          yield* activeProject(projectId);
        }
      }
      if (input.accessLevel !== "read-only") {
        const denial = managedRuntimeModeDenial(context.managedPolicy, input.accessLevel);
        if (denial !== undefined) {
          return yield* new FideClientError({ message: denial });
        }
      }
      return yield* store.updateKey(input).pipe(Effect.mapError(toRpcError));
    }),
    [WS_METHODS.fideEnvironmentApiKeyRevoke]: (input: FideRevokeEnvironmentApiKeyInput) =>
      store.revokeKey(input).pipe(Effect.mapError(toRpcError)),
  };
};
