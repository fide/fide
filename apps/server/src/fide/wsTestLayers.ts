import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { TaskFolderStore } from "../workspace/TaskFolderStore.ts";
import * as FideDatabase from "./persistence/FideDatabase.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ClientAccessStore } from "./client/ClientAccessStore.ts";
import { BuiltinToolPolicyStore } from "./mcp/BuiltinToolPolicyStore.ts";
import { ThreadSuggestionStore } from "./suggestions/ThreadSuggestionStore.ts";
import * as PluginRecord from "./plugins/PluginRecord.ts";
import * as PluginSource from "./plugins/PluginSource.ts";
import { PluginToolCatalog } from "./plugins/PluginToolCatalog.ts";
import { FideProviderCredentials } from "./providerTurnGuard.ts";

/**
 * Minimal Fide service layer for upstream tests and benchmarks that mount `ws.ts` layers directly.
 * Keeps upstream test harnesses to a single import and `Layer.provide` line.
 */
export const layerFideWsTest = Layer.mergeAll(
  Layer.mock(EventSinkV2)({}),
  Layer.mock(TaskFolderStore)({}),
  FideDatabase.layerMemory,
  Layer.mock(ClientAccessStore)({ onAccessRevoked: () => () => undefined }),
  Layer.mock(BuiltinToolPolicyStore)({}),
  Layer.mock(ThreadSuggestionStore)({ clearThread: () => Effect.void }),
  FideProviderCredentials.layer,
  Layer.mock(PluginRecord.PluginRecord)({}),
  Layer.mock(PluginSource.PluginSource)({}),
  PluginToolCatalog.layer,
);
