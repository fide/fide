import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Layer from "effect/Layer";

import * as ProjectionStoreV2 from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as A2AServer from "./a2a/A2AServer.ts";
import { OAuthAudienceStore } from "./auth/OAuthAudienceStore.ts";
import { ClientAccessStore } from "./client/ClientAccessStore.ts";
import * as ClientApiServer from "./client/ClientApiServer.ts";
import { ClientTokenService } from "./client/ClientTokenService.ts";
import { ExternalTurnRegistry } from "./client/ExternalTurnRegistry.ts";
import { HeadlessTurnRunner } from "./client/HeadlessTurnRunner.ts";
import * as FideControlServer from "./FideControlServer.ts";
import { BuiltinToolPolicyStore } from "./mcp/BuiltinToolPolicyStore.ts";
import { ExternalThreadScopeStore } from "./mcp/ExternalThreadScopeStore.ts";
import { PluginConnections } from "./plugins/PluginConnections.ts";
import { PluginEditGrants } from "./plugins/PluginEditGrants.ts";
import * as PluginHooks from "./plugins/PluginHooks.ts";
import * as PluginOAuth from "./plugins/PluginOAuth.ts";
import * as PluginRecord from "./plugins/PluginRecord.ts";
import * as PluginSkills from "./plugins/PluginSkills.ts";
import * as PluginSource from "./plugins/PluginSource.ts";
import { PluginToolCatalog } from "./plugins/PluginTools.ts";
import { PluginViewWatcher } from "./plugins/PluginViewWatcher.ts";
import {
  FideCommercialTurnGate,
  FideProviderCredentials,
  FideRemoteMcpTurnGate,
} from "./providerTurnGuard.ts";
import { SandboxActivity } from "./SandboxActivity.ts";
import { ThreadSuggestionStore } from "./suggestions/ThreadSuggestionStore.ts";

// Upstream services Fide's additions read that upstream's route group does not provide itself.
// Layers memoize by reference, so these are the instances the runtime already uses.
const layerUpstreamServices = Layer.mergeAll(
  RuntimeLayer.layerEventSink,
  TaskFolderStore.layer,
  PreviewAgentActivity.layer,
  ProjectStore.layer,
  ProjectionStoreV2.layer,
  IdAllocator.layer,
);

const layerStores = Layer.mergeAll(
  ClientAccessStore.layer,
  OAuthAudienceStore.layer,
  ExternalThreadScopeStore.layer,
  BuiltinToolPolicyStore.layer,
  ThreadSuggestionStore.layer,
  ClientTokenService.layer,
  SandboxActivity.layer,
  FideProviderCredentials.layer,
  FideRemoteMcpTurnGate.layer,
  FideCommercialTurnGate.layer,
  PluginRecord.PluginRecord.layer,
  PluginToolCatalog.layer,
  PluginViewWatcher.layer,
  PluginEditGrants.layer,
  PluginConnections.layer,
);

const layerServices = Layer.mergeAll(
  // Reads the thread scope store and turn registry with `serviceOption` when built, so both are
  // provided to it rather than merged beside it.
  HeadlessTurnRunner.layer.pipe(Layer.provideMerge(ExternalTurnRegistry.layer)),
  PluginSource.PluginSource.layer,
  PluginOAuth.PluginOAuth.layer,
  PluginSkills.layer,
).pipe(Layer.provideMerge(layerStores), Layer.provideMerge(layerUpstreamServices));

/**
 * Fide's routes and background work, plus the Fide services upstream's WebSocket, `/mcp` and MCP
 * OAuth layers read. `server.ts` provides this to its whole route group, so every route sees the
 * same instance of each service. `FideDatabase` comes from `layerMakeServer`.
 */
export const layer = Layer.mergeAll(
  FideControlServer.routeLayer,
  ClientApiServer.routeLayer,
  A2AServer.routeLayer,
  PluginOAuth.layerCallbackRoute,
  // Calls a plugin's hook tools when Fide's events happen.
  PluginHooks.layer,
).pipe(Layer.provideMerge(layerServices));
