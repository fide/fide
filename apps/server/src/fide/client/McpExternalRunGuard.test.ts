import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import { ServerSecretStore } from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as AttachmentHandlers from "../../mcp/toolkits/attachment/handlers.ts";
import { AttachmentToolkit } from "../../mcp/toolkits/attachment/tools.ts";
import * as ThreadHandlers from "../../mcp/toolkits/thread/handlers.ts";
import { ThreadToolkit } from "../../mcp/toolkits/thread/tools.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScheduledTasks from "../../scheduledTasks/ScheduledTaskService.ts";
import { ClientAccessStore } from "./ClientAccessStore.ts";
import { ExternalTurnRegistry, PersonalOAuthConcurrencyError } from "./ExternalTurnRegistry.ts";
import {
  checkMcpProjectRuntimeCeiling,
  withMcpExternalTurnTracking,
} from "./McpExternalRunGuard.ts";

const projectId = ProjectId.make("project-a");
const threadId = ThreadId.make("thread-a");
const runId = RunId.make("run-a");
const instanceId = ProviderInstanceId.make("claudeAgent");

const keyCaller: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment-guard-test"),
  requestNamespace: "client:key",
  thread: undefined,
  client: { sessionId: "key", label: "Key", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  keyId: "k1",
};

const agentCaller: McpInvocationContext.McpInvocationScope = {
  ...keyCaller,
  client: undefined,
  keyId: undefined,
  thread: {
    threadId,
    providerSessionId: "provider-session",
    providerInstanceId: instanceId,
  },
};

const projectCappedAt = (
  runtimeMode: "approval-required" | "full-access",
  options: { readonly enabled?: boolean } = {},
) =>
  Layer.mock(ClientAccessStore)({
    onAccessRevoked: () => () => {},
    get: () => Effect.succeedSome({ runtimeMode, enabled: options.enabled ?? true } as never),
  });

it.effect("refuses an outside launch above the project's permission limit", () =>
  Effect.gen(function* () {
    const refused = yield* checkMcpProjectRuntimeCeiling({
      scope: keyCaller,
      projectId,
      targetRuntimeMode: "full-access",
    }).pipe(Effect.flip);
    assert.instanceOf(refused, OrchestratorMcpFailure);
    assert.strictEqual(refused.code, "capability_denied");

    yield* checkMcpProjectRuntimeCeiling({
      scope: keyCaller,
      projectId,
      targetRuntimeMode: "approval-required",
    });
  }).pipe(Effect.provide(projectCappedAt("approval-required"))),
);

it.effect("leaves an agent's own launches to its thread's limits", () =>
  checkMcpProjectRuntimeCeiling({
    scope: agentCaller,
    projectId,
    targetRuntimeMode: "full-access",
  }).pipe(Effect.provide(projectCappedAt("approval-required"))),
);

it.effect("applies the limit only while Client Access is on", () =>
  checkMcpProjectRuntimeCeiling({
    scope: keyCaller,
    projectId,
    targetRuntimeMode: "full-access",
  }).pipe(Effect.provide(projectCappedAt("approval-required", { enabled: false }))),
);

/** A registry holding one slot, recording what it tracks and when the slot comes back. */
const fakeRegistry = () => {
  const state = { held: false, tracked: [] as RunId[], released: 0 };
  const layer = Layer.mock(ExternalTurnRegistry)({
    acquirePersonalOAuthSlot: () =>
      state.held
        ? Effect.fail(new PersonalOAuthConcurrencyError({ message: "one at a time" }))
        : Effect.sync(() => {
            state.held = true;
            return Effect.sync(() => {
              state.held = false;
              state.released += 1;
            });
          }),
    trackRunUntilEnded: (run) => Effect.sync(() => void state.tracked.push(run.runId)),
    activePersonalOAuthCount: () => (state.held ? 1 : 0),
  });
  return { state, layer };
};

it.effect("tracks an outside run and holds the slot until the run ends", () => {
  const registry = fakeRegistry();
  return Effect.gen(function* () {
    yield* withMcpExternalTurnTracking({
      scope: keyCaller,
      projectId,
      instanceId,
      dispatch: Effect.succeed({ threadId, runId }),
    });
    assert.deepStrictEqual(registry.state.tracked, [runId]);
    // The registry releases the slot when the run ends, not the guard.
    assert.isTrue(registry.state.held);

    const second = yield* withMcpExternalTurnTracking({
      scope: keyCaller,
      projectId,
      instanceId,
      dispatch: Effect.succeed({ threadId, runId }),
    }).pipe(Effect.flip);
    assert.instanceOf(second, OrchestratorMcpFailure);
    assert.strictEqual(second.code, "capability_denied");
  }).pipe(Effect.provide(registry.layer));
});

it.effect("gives the slot back when an outside dispatch fails or starts no run", () => {
  const registry = fakeRegistry();
  return Effect.gen(function* () {
    yield* withMcpExternalTurnTracking({
      scope: keyCaller,
      projectId,
      instanceId,
      dispatch: Effect.fail("refused"),
    }).pipe(Effect.flip);
    assert.isFalse(registry.state.held);

    yield* withMcpExternalTurnTracking({
      scope: keyCaller,
      projectId,
      instanceId,
      dispatch: Effect.succeed({ threadId, runId: undefined }),
    });
    assert.isFalse(registry.state.held);
    assert.strictEqual(registry.state.released, 2);
    assert.deepStrictEqual(registry.state.tracked, []);
  }).pipe(Effect.provide(registry.layer));
});

const sessionClient = (
  extra: Partial<McpInvocationContext.McpInvocationScope> = {},
): McpInvocationContext.McpInvocationScope => ({
  ...keyCaller,
  requestNamespace: "client:session",
  client: { sessionId: "session", label: "Claude Code", access: "full-access" },
  keyId: undefined,
  ...extra,
});
const fullAccessThread = liveThreadShell(ThreadId.make("thread-full-access"), {
  runtimeMode: "full-access",
});
// A project-limited OAuth grant is held to the project's limit; the other clients act as the owner.
const projectGrant = sessionClient({ projectScope: new Set([fullAccessThread.projectId]) });
const wholeEnvironmentSession = sessionClient();
const linkedEnvironment = sessionClient({
  client: { sessionId: "peer", label: "Laptop", access: "full-access", linked: true },
});
const ownedImage = {
  type: "image",
  id: "owned-image",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 12,
} as const;

/** The real thread and attachment tools over fakes that record what reached the thread. */
const threadTools = (started: Array<string>) => {
  const record = (type: string) => Effect.sync(() => void started.push(type));
  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: () => Effect.succeed(fullAccessThread),
    getProjectThreadRecords: () =>
      Effect.succeed({
        ...idleThreadProjection(fullAccessThread),
        messages: [{ attachments: [ownedImage] } as never],
      }),
    dispatch: (command) => record(command.type).pipe(Effect.as({ sequence: 1 } as never)),
    sendToThread: () =>
      record("thread.send").pipe(
        Effect.as({
          run: { id: runId, status: "running" },
          message: { attachments: [ownedImage] },
        } as never),
      ),
  });
  return Layer.mergeAll(
    McpHttpServer.toolkitRegistration(ThreadToolkit, ThreadHandlers.layer),
    McpHttpServer.toolkitRegistration(AttachmentToolkit, AttachmentHandlers.layer),
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      Layer.mergeAll(
        threads,
        Layer.mock(ProviderRegistry.ProviderRegistry)({}),
        Layer.mock(ThreadSearch.ThreadSearch)({}),
        Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
        Layer.mock(AssetSigner.AssetSigner)({}),
        Layer.mock(PendingUploadOwners.PendingUploadOwners)({ owns: () => true }),
        Layer.mock(ServerSecretStore)({}),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-run-guard-test-" }),
        Layer.mock(DocumentText.DocumentText)({}),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const callAs = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.map(({ content }) =>
      content.map((part) => (part.type === "text" ? part.text : "")).join(""),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(
      McpSchema.McpServerClient,
      McpSchema.McpServerClient.of({
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities: {},
        clientInfo: { name: "guard-test", version: "1" },
        initializePayload: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "guard-test", version: "1" },
        },
        getClient: Effect.die("unused"),
      }),
    ),
  );

const queuedRunId = RunId.make("run-queued");
const ceilingCalls = [
  [
    "t3_queue",
    { action: "edit", threadId: fullAccessThread.id, queuedRunId, text: "Do more" },
    "queued-run.edit",
  ],
  [
    "t3_queue",
    {
      action: "promote_to_steer",
      threadId: fullAccessThread.id,
      queuedRunId,
      targetRunId: RunId.make("run-active"),
    },
    "queued-message.promote-to-steer",
  ],
  [
    "t3_thread_send_attachments",
    { threadId: fullAccessThread.id, attachments: [ownedImage] },
    "thread.send",
  ],
] as const;

it.effect.each(ceilingCalls)(
  "holds a project-limited grant's %s above the project's permission limit to it",
  ([name, args]) => {
    const started: Array<string> = [];
    return Effect.gen(function* () {
      const text = yield* callAs(projectGrant, name, args);
      assert.include(text, "caps external access at approval-required");
      assert.deepStrictEqual(started, []);
    }).pipe(
      Effect.provide(threadTools(started)),
      Effect.provide(projectCappedAt("approval-required")),
      Effect.provide(fakeRegistry().layer),
    );
  },
);

it.effect.each(ceilingCalls)(
  "lets a project-limited grant's %s within the project's permission limit through",
  ([name, args, expected]) => {
    const started: Array<string> = [];
    return Effect.gen(function* () {
      const text = yield* callAs(projectGrant, name, args);
      assert.deepStrictEqual(started, [expected], text);
    }).pipe(
      Effect.provide(threadTools(started)),
      Effect.provide(projectCappedAt("full-access")),
      Effect.provide(fakeRegistry().layer),
    );
  },
);

it.effect.each([
  ["a whole-environment session", wholeEnvironmentSession],
  ["a linked environment", linkedEnvironment],
] as const)("leaves %s to its own level, above the project's limit", ([, scope]) => {
  const started: Array<string> = [];
  return Effect.gen(function* () {
    for (const [name, args] of ceilingCalls) {
      yield* callAs(scope, name, args);
    }
    assert.deepStrictEqual(
      started,
      ceilingCalls.map(([, , expected]) => expected),
    );
  }).pipe(
    Effect.provide(threadTools(started)),
    Effect.provide(projectCappedAt("approval-required")),
    Effect.provide(fakeRegistry().layer),
  );
});

it.effect("tracks a key's attachment send and holds its slot, like a plain send", () => {
  const registry = fakeRegistry();
  const started: Array<string> = [];
  return Effect.gen(function* () {
    const send = { threadId: fullAccessThread.id, attachments: [ownedImage] };
    yield* callAs(keyCaller, "t3_thread_send_attachments", send);
    assert.deepStrictEqual(registry.state.tracked, [runId]);
    assert.include(yield* callAs(keyCaller, "t3_thread_send_attachments", send), "one at a time");
    assert.deepStrictEqual(started, ["thread.send"]);
  }).pipe(
    Effect.provide(threadTools(started)),
    Effect.provide(projectCappedAt("full-access")),
    Effect.provide(registry.layer),
  );
});
