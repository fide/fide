import { McpServerIcons } from "../mcp/McpServerIcons.ts";
import {
  AuthProvidersManageScope,
  type FideAccessSetModeInput,
  FideAuthError,
  FideBuiltinToolsError,
  type FideAuthUpdateClientSessionScopesInput,
  FideClientError,
  FideProviderEligibilityError,
  type FideProviderEligibilityInput,
  FidePluginError,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpClient } from "effect/http";
import { RpcGroup } from "effect/rpc";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { setEnvironmentAccessModeAsCaller } from "./accessMode.ts";
import { ExternalTurnRegistry } from "./client/ExternalTurnRegistry.ts";
import { ClientAccessStore } from "./client/ClientAccessStore.ts";
import { OAuthAudienceStore } from "./auth/OAuthAudienceStore.ts";
import { makeClientAccessRpcHandlers } from "./client/ClientAccessRpc.ts";
import { makeBuiltinToolPolicyRpcHandlers } from "./mcp/BuiltinToolPolicyRpc.ts";
import { BuiltinToolPolicyStore } from "./mcp/BuiltinToolPolicyStore.ts";
import { PluginConnections } from "./plugins/PluginConnections.ts";
import { PluginEditGrants } from "./plugins/PluginEditGrants.ts";
import * as PluginOAuth from "./plugins/PluginOAuth.ts";
import * as PluginRecord from "./plugins/PluginRecord.ts";
import { makePluginRpcHandlers } from "./plugins/PluginRpc.ts";
import * as PluginSource from "./plugins/PluginSource.ts";
import { PluginToolCatalog } from "./plugins/PluginTools.ts";
import { PluginViewWatcher } from "./plugins/PluginViewWatcher.ts";
import { FideProviderCredentials, type ProviderTurnGuard } from "./providerTurnGuard.ts";
import { makeThreadSuggestionRpcHandlers } from "./suggestions/ThreadSuggestionRpc.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { TaskFolderStore } from "../workspace/TaskFolderStore.ts";
import { FideDatabase } from "./persistence/FideDatabase.ts";
import type { FideCaller } from "./linkIdentity.ts";
import { makeT3ImportHandlers } from "./t3Import/T3ImportRpc.ts";
import { ThreadSuggestionStore } from "./suggestions/ThreadSuggestionStore.ts";
import type { FideTurnGateShape } from "./turnGate.ts";
import { FideWsConnection } from "./wsConnection.ts";

/**
 * Request handlers run in the HTTP router's context, so the Fide RPC services are captured
 * once with the server and provided to each connection.
 */
export const captureFideRpcServices = Effect.gen(function* () {
  const pluginRecord = yield* PluginRecord.PluginRecord;
  const pluginSource = yield* PluginSource.PluginSource;
  const pluginToolCatalog = yield* PluginToolCatalog;
  const pluginOAuth = yield* Effect.serviceOption(PluginOAuth.PluginOAuth);
  const pluginViewWatcher = yield* Effect.serviceOption(PluginViewWatcher);
  const pluginEditGrants = yield* Effect.serviceOption(PluginEditGrants);
  const pluginConnections = yield* Effect.serviceOption(PluginConnections);
  const mcpClientOAuth = yield* Effect.serviceOption(McpClientOAuth.McpClientOAuth);
  const clientAccessStore = yield* ClientAccessStore;
  const oauthAudienceStore = yield* Effect.serviceOption(OAuthAudienceStore);
  const builtinToolPolicyStore = yield* BuiltinToolPolicyStore;
  const threadSuggestionStore = yield* ThreadSuggestionStore;
  const providerCredentials = yield* FideProviderCredentials;
  const externalTurnRegistry = yield* Effect.serviceOption(ExternalTurnRegistry);
  const icons = yield* Effect.serviceOption(McpServerIcons);
  return Layer.mergeAll(
    Layer.succeed(EventSinkV2, yield* EventSinkV2),
    ...(Option.isSome(icons) ? [Layer.succeed(McpServerIcons, icons.value)] : []),
    Layer.succeed(TaskFolderStore, yield* TaskFolderStore),
    Layer.succeed(FideDatabase, yield* FideDatabase),
    Layer.succeed(PluginRecord.PluginRecord, pluginRecord),
    Layer.succeed(FideProviderCredentials, providerCredentials),
    Layer.succeed(PluginSource.PluginSource, pluginSource),
    Layer.succeed(PluginToolCatalog, pluginToolCatalog),
    Layer.succeed(ClientAccessStore, clientAccessStore),
    ...(Option.isSome(oauthAudienceStore)
      ? [Layer.succeed(OAuthAudienceStore, oauthAudienceStore.value)]
      : []),
    Layer.succeed(BuiltinToolPolicyStore, builtinToolPolicyStore),
    Layer.succeed(ThreadSuggestionStore, threadSuggestionStore),
    ...(Option.isSome(pluginOAuth)
      ? [Layer.succeed(PluginOAuth.PluginOAuth, pluginOAuth.value)]
      : []),
    ...(Option.isSome(pluginViewWatcher)
      ? [Layer.succeed(PluginViewWatcher, pluginViewWatcher.value)]
      : []),
    ...(Option.isSome(pluginEditGrants)
      ? [Layer.succeed(PluginEditGrants, pluginEditGrants.value)]
      : []),
    ...(Option.isSome(pluginConnections)
      ? [Layer.succeed(PluginConnections, pluginConnections.value)]
      : []),
    ...(Option.isSome(mcpClientOAuth)
      ? [Layer.succeed(McpClientOAuth.McpClientOAuth, mcpClientOAuth.value)]
      : []),
    ...(Option.isSome(externalTurnRegistry)
      ? [Layer.succeed(ExternalTurnRegistry, externalTurnRegistry.value)]
      : []),
  );
});

const registeredWorkspacesError = () =>
  new FidePluginError({ message: "Could not read registered project workspaces." });

/** Handlers for the `fide.*` RPCs, served by `layerFideWsRpc`. */
export const makeFideRpcHandlers = Effect.fn("fide.makeFideRpcHandlers")(function* (input: {
  readonly fideCaller: FideCaller;
  readonly currentSession: EnvironmentAuth.AuthenticatedSession;
  readonly projectStore: ProjectStore.ProjectStoreV2["Service"];
  readonly providerRegistry: ProviderRegistry.ProviderRegistry["Service"];
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly turnGuard: ProviderTurnGuard;
  readonly turnGate: FideTurnGateShape;
}) {
  const { currentSession, projectStore, providerRegistry, threadManagement, turnGuard, turnGate } =
    input;
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const externalTurnRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(ExternalTurnRegistry),
  );
  const accessModeServices = {
    secrets: yield* ServerSecretStore.ServerSecretStore,
    sessions: yield* SessionStore.SessionStore,
    environmentAuth,
    ...(externalTurnRegistry ? { externalTurnRegistry } : {}),
  };
  const config = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const hostEnvironment = yield* HostProcess.Environment;
  const pluginRecord = yield* PluginRecord.PluginRecord;
  const pluginSource = yield* PluginSource.PluginSource;
  const pluginToolCatalog = yield* PluginToolCatalog;
  const pluginOAuth = yield* Effect.serviceOption(PluginOAuth.PluginOAuth);
  const pluginViewWatcher = yield* Effect.serviceOption(PluginViewWatcher);
  const pluginEditGrants = yield* Effect.serviceOption(PluginEditGrants);
  const pluginConnections = yield* Effect.serviceOption(PluginConnections);
  const mcpClientOAuth = yield* Effect.serviceOption(McpClientOAuth.McpClientOAuth);
  const clientAccessStore = yield* ClientAccessStore;
  const builtinToolPolicyStore = yield* BuiltinToolPolicyStore;
  const threadSuggestionStore = yield* ThreadSuggestionStore;
  const pluginPath = yield* Path.Path;
  const pluginSpawner = yield* Effect.serviceOption(ChildProcessSpawner);
  const pluginHttpClient = yield* Effect.serviceOption(HttpClient.HttpClient);

  return {
    ...(yield* makeT3ImportHandlers(input.fideCaller)),
    ...makePluginRpcHandlers(
      pluginRecord,
      pluginSource,
      {
        getViewProject: (threadId) =>
          threadManagement.getThreadShell(threadId).pipe(
            Effect.mapError(
              (cause) =>
                new FidePluginError({
                  message: `Unable to read the view’s thread: ${cause.message}`,
                }),
            ),
            Effect.flatMap((shell) =>
              shell === null || shell.deletedAt !== null
                ? Effect.fail(
                    new FidePluginError({ message: "The view's thread no longer exists." }),
                  )
                : Effect.succeed(shell.projectId),
            ),
          ),
        settings: serverSettings,
        stateDir: config.stateDir,
        path: pluginPath,
        getProviders: providerRegistry.getProviders,
        projectRoots: projectStore.listShells().pipe(
          Effect.map((projects) => projects.map((project) => project.workspaceRoot)),
          Effect.mapError(registeredWorkspacesError),
        ),
        projectRoot: (projectId) =>
          projectStore.getShell(projectId).pipe(
            Effect.mapError(registeredWorkspacesError),
            Effect.flatMap((project) =>
              Option.isNone(project)
                ? Effect.fail(
                    new FidePluginError({ message: "Select a registered project workspace." }),
                  )
                : Effect.succeed(project.value.workspaceRoot),
            ),
          ),
        icons: currentSession.scopes.includes(AuthProvidersManageScope)
          ? Option.getOrUndefined(yield* Effect.serviceOption(McpServerIcons))
          : undefined,
        hostEnv: hostEnvironment,
        spawner: pluginSpawner,
        httpClient: pluginHttpClient,
        viewWatcher: Option.getOrUndefined(pluginViewWatcher),
        editGrants: Option.getOrUndefined(pluginEditGrants),
        connections: Option.getOrUndefined(pluginConnections),
        mcpOAuth: Option.getOrUndefined(mcpClientOAuth),
      },
      pluginToolCatalog,
      Option.getOrUndefined(pluginOAuth),
    ),
    ...makeClientAccessRpcHandlers(clientAccessStore, {
      activeProjects: projectStore.listShells(),
      getProviders: providerRegistry.getProviders,
      commercialDenial: (instanceId) =>
        turnGuard.commercialDenial(instanceId).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Fide environment access check failed", error._tag),
          ),
          Effect.mapError(
            () =>
              new FideClientError({
                message: "Fide couldn't read this environment's provider credentials. Try again.",
              }),
          ),
        ),
      managedPolicy: serverSettings.managedPolicy,
      audienceStore: Option.getOrUndefined(yield* Effect.serviceOption(OAuthAudienceStore)),
    }),
    ...makeBuiltinToolPolicyRpcHandlers(builtinToolPolicyStore, {
      projectExists: (projectId) =>
        projectStore.getShell(projectId).pipe(
          Effect.map(Option.isSome),
          Effect.tapError((error) =>
            Effect.logWarning("Fide environment access check failed", error._tag),
          ),
          Effect.mapError(
            () =>
              new FideBuiltinToolsError({ message: "Could not read this environment's projects." }),
          ),
        ),
    }),
    ...makeThreadSuggestionRpcHandlers(threadSuggestionStore, {
      turnGuard,
      turnGate,
      threadManagement,
    }),
    [WS_METHODS.fideAuthUpdateClientSessionScopes]: (
      update: FideAuthUpdateClientSessionScopesInput,
    ) =>
      environmentAuth.updateClientSessionScopes({ ...update, callerSession: currentSession }).pipe(
        Effect.tapError((error) =>
          error._tag === "ServerAuthClientSessionScopesRejectedError"
            ? Effect.void
            : Effect.logError("Failed to update client session scopes.", error),
        ),
        Effect.mapError(
          (error) =>
            new FideAuthError({
              message:
                error._tag === "ServerAuthClientSessionScopesRejectedError"
                  ? error.message
                  : "Fide couldn't update this session's permissions.",
            }),
        ),
      ),
    [WS_METHODS.fideAccessSetMode]: (input: FideAccessSetModeInput) =>
      turnGuard.readContext.pipe(
        Effect.flatMap((context) =>
          setEnvironmentAccessModeAsCaller(accessModeServices, context, input.accessMode),
        ),
        Effect.tapError((error) =>
          error._tag === "FideAccessModeError"
            ? Effect.void
            : Effect.logError("Failed to change this environment's access mode.", error),
        ),
        Effect.mapError(
          (error) =>
            new FideAuthError({
              message:
                error._tag === "FideAccessModeError"
                  ? error.message
                  : "Fide couldn't change who can access this environment.",
            }),
        ),
      ),
    [WS_METHODS.fideProvidersEligibility]: (input: FideProviderEligibilityInput) =>
      turnGuard.eligibility(input).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Fide environment access check failed", error._tag),
        ),
        Effect.mapError(
          () =>
            new FideProviderEligibilityError({
              message: "Fide couldn't read this environment's provider credentials.",
            }),
        ),
      ),
  };
});

// Same middleware as ws.ts's server group, so these handlers match the RPCs the server routes.
const ServerWsRpcGroup = WsRpcGroup.middleware(RpcInstrumentation.RpcInstrumentation);
type ServerWsRpc = RpcGroup.Rpcs<typeof ServerWsRpcGroup>;

export type FideWsRpcTag = `fide.${string}`;
type FideWsRpc = Extract<ServerWsRpc, { readonly _tag: FideWsRpcTag }>;
export const isFideWsRpc = (rpc: ServerWsRpc): rpc is FideWsRpc => rpc._tag.startsWith("fide.");

const FideWsRpcGroup = RpcGroup.make(
  ...Array.from(ServerWsRpcGroup.requests.values()).filter(isFideWsRpc),
);

/** The `fide.*` RPCs of one WebSocket connection; ws.ts serves every other RPC. */
export const layerFideWsRpc = FideWsRpcGroup.toLayer(
  Effect.gen(function* () {
    const connection = yield* FideWsConnection;
    return FideWsRpcGroup.of(
      yield* makeFideRpcHandlers({
        fideCaller: connection.caller,
        currentSession: connection.session,
        projectStore: yield* ProjectStore.ProjectStoreV2,
        providerRegistry: yield* ProviderRegistry.ProviderRegistry,
        threadManagement: yield* ThreadManagementService.ThreadManagementService,
        turnGuard: connection.turnGuard,
        turnGate: connection.turnGate,
      }),
    );
  }),
);
