import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  McpServerName,
  type McpServerConfig,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderInstanceId,
  type ResolvedMcpServer,
  RunId,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as McpClientOAuth from "../../mcp/McpClientOAuth.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpSignInNotices from "../../mcp/McpSignInNotices.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "../../mcp/toolkits/environment/handlers.ts";
import { EnvironmentToolkit } from "../../mcp/toolkits/environment/tools.ts";
import * as McpSignIn from "../../mcpApps/McpSignIn.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as HostResources from "../../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../../resourceTelemetry/NativeTelemetryClient.ts";
import * as ServerSettingsService from "../../serverSettings.ts";

// Fide routes an agent's project-scoped `t3_mcp_server_update` through McpSignIn, and serializes
// McpSignIn's saves; see docs/plans/upstream-backlog/mcp-project-scope-sign-in.md in fide-internal.

const environmentId = EnvironmentId.make("environment-project-sign-in");
const threadId = ThreadId.make("thread-a");
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const at = (url: string) => ({
  enabled: true,
  transport: { type: "http" as const, url, headers: [] },
});

/** OAuth grants by server name, address and client, as the real store matches them. */
const makeGrants = (beforeHoldsToken: Effect.Effect<void> = Effect.void) => {
  const grantOf = (server: ResolvedMcpServer) =>
    server.transport.type === "http"
      ? `${server.name}\n${server.transport.url}\n${server.transport.oauth?.clientId ?? ""}`
      : server.name;
  const held = new Set<string>();
  const signedOut: Array<ResolvedMcpServer> = [];
  const notices: Array<string> = [];
  const layer = Layer.mergeAll(
    Layer.succeed(
      McpClientOAuth.McpClientOAuth,
      McpClientOAuth.McpClientOAuth.of({
        status: (server) =>
          Effect.succeed(
            held.has(grantOf(server)) ? ("signedIn" as const) : ("signedOut" as const),
          ),
        accessToken: () => Effect.undefined,
        holdsToken: (server) =>
          beforeHoldsToken.pipe(Effect.andThen(Effect.sync(() => held.has(grantOf(server))))),
        start: () => Effect.succeed({ authorizationUrl: "https://auth.example/authorize" }),
        complete: (server) => Effect.sync(() => void held.add(grantOf(server))),
        signOut: (server) =>
          Effect.sync(() => {
            signedOut.push(server);
            held.delete(grantOf(server));
          }),
      }),
    ),
    Layer.succeed(
      McpSignInNotices.McpSignInNotices,
      McpSignInNotices.McpSignInNotices.of({
        announce: (_threadId, server, requested) =>
          Effect.sync(() => void notices.push(`${server}${requested ? " (requested)" : ""}`)),
      }),
    ),
  );
  return {
    layer,
    signedOut,
    notices,
    add: (name: string, transport: ResolvedMcpServer["transport"]) =>
      void held.add(grantOf({ name, transport })),
    holds: (name: string, transport: ResolvedMcpServer["transport"]) =>
      held.has(grantOf({ name, transport })),
  };
};

/** McpSignIn over test settings; the services its save path never reads are empty stubs. */
const signInFor = (
  grants: ReturnType<typeof makeGrants>,
  settings: {
    readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
    readonly projectSettingsOverrides?: ServerSettings["projectSettingsOverrides"];
    readonly threadProjectId?: ProjectId;
  },
) =>
  McpSignIn.McpSignIn.pipe(
    Effect.provide(
      Layer.fresh(McpSignIn.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            grants.layer,
            ServerSettingsService.ServerSettingsService.layerTest({
              mcpGatewayEnabled: true,
              mcpServers: settings.mcpServers ?? {},
              projectSettingsOverrides: settings.projectSettingsOverrides ?? {},
            }),
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              getThreadShell: () =>
                Effect.succeed({
                  ...liveThreadShell(threadId),
                  projectId: settings.threadProjectId ?? projectA,
                }),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
            McpProviderSessions.layer,
            Layer.succeed(
              ThreadManagementService.ThreadManagementService,
              {} as unknown as ThreadManagementService.ThreadManagementService["Service"],
            ),
            Layer.succeed(
              ProviderSessionManager.ProviderSessionManagerV2,
              {} as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"],
            ),
          ),
        ),
      ),
    ),
  );

it.effect(
  "asks an agent's thread to sign in to a project server it adds, and forgets old ones",
  () =>
    Effect.gen(function* () {
      const grants = makeGrants();
      const service = yield* signInFor(grants, { threadProjectId: projectA });
      const name = McpServerName.make("added");
      const added = at("https://added.example/mcp");
      const moved = at("https://moved.example/mcp");

      const saved = yield* service.saveServer({
        threadId,
        projectId: projectA,
        name,
        config: added,
      });
      assert.deepStrictEqual(saved.projectSettingsOverrides[projectA]?.mcpServers?.[name], added);
      assert.isFalse(Object.hasOwn(saved.mcpServers, name));
      assert.deepStrictEqual(grants.notices, ["added (requested)"]);

      // Signed in from that notice, then moved: the old address's grant goes, and the new one asks.
      grants.add(name, added.transport);
      yield* service.saveServer({ threadId, projectId: projectA, name, config: moved });
      assert.deepStrictEqual(grants.signedOut, [{ name, transport: added.transport }]);
      assert.deepStrictEqual(grants.notices, ["added (requested)", "added (requested)"]);

      grants.add(name, moved.transport);
      yield* service.saveServer({ threadId, projectId: projectA, name, config: null });
      assert.deepStrictEqual(grants.signedOut.at(-1), { name, transport: moved.transport });
    }),
);

it.effect("keeps the environment's sign-in when a project's same-named server changes", () =>
  Effect.gen(function* () {
    const shared = at("https://shared.example/mcp");
    const own = at("https://own.example/mcp");
    const grants = makeGrants();
    const service = yield* signInFor(grants, {
      mcpServers: { shared },
      projectSettingsOverrides: { [projectA]: { mcpServers: { shared } } },
    });
    const name = McpServerName.make("shared");
    grants.add(name, shared.transport);
    // The project leaves the address it shared with the environment, then drops its own server.
    yield* service.saveServer({ threadId: undefined, projectId: projectA, name, config: own });
    grants.add(name, own.transport);
    yield* service.saveServer({ threadId: undefined, projectId: projectA, name, config: null });
    assert.deepStrictEqual(grants.signedOut, [{ name, transport: own.transport }]);
    assert.isTrue(grants.holds(name, shared.transport));
  }),
);

it.effect("signs out a grant two projects shared when both leave it at once", () =>
  Effect.gen(function* () {
    const shared = at("https://shared.example/mcp");
    const entered = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const grants = makeGrants(
      Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(gate))),
    );
    const service = yield* signInFor(grants, {
      projectSettingsOverrides: {
        [projectA]: { mcpServers: { shared } },
        [projectB]: { mcpServers: { shared } },
      },
    });
    const name = McpServerName.make("shared");
    grants.add(name, shared.transport);
    const save = (projectId: ProjectId, config: typeof shared | null) =>
      service
        .saveServer({ threadId: undefined, projectId, name, config })
        .pipe(Effect.forkChild({ startImmediately: true }));
    // The first project's move stops before saving, checking its new address for an old grant.
    // The second project's removal starts then: read before the move saved, each would keep the
    // shared grant for the other.
    const moving = yield* save(projectA, at("https://moved.example/mcp"));
    yield* Deferred.await(entered);
    const removing = yield* save(projectB, null);
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(moving);
    yield* Fiber.join(removing);
    assert.deepStrictEqual(grants.signedOut, [{ name, transport: shared.transport }]);
  }),
);

// The agent's tool, end to end: a project server it adds that needs OAuth asks its thread to sign in.
const seedProjectThread = Layer.effectDiscard(
  Effect.gen(function* () {
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    yield* projectStore.apply({
      sequence: 1,
      eventId: EventId.make("seed:project-a"),
      aggregateKind: "project",
      aggregateId: projectA,
      occurredAt: "2026-10-18T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: projectA,
        title: "Project A",
        workspaceRoot: "/workspace/project-a",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:00.000Z",
      },
    });
    const runId = RunId.make("run-a");
    const codex = ProviderInstanceId.make("codex");
    const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
      {
        id: EventId.make("seed:thread-a"),
        type: "thread.created",
        threadId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: idleThreadProjection({ ...liveThreadShell(threadId), projectId: projectA }).thread,
      },
      {
        id: EventId.make("seed:run-a"),
        type: "run.created",
        threadId,
        runId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: codex,
          modelSelection: { instanceId: codex, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make("msg-a"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: DateTime.makeUnsafe(0),
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ];
    yield* (yield* EventSink.EventSinkV2).write({ events });
  }),
);

it.effect("t3_mcp_server_update with projectId asks the agent's thread to sign in", () => {
  const grants = makeGrants();
  const layerSupport = seedProjectThread.pipe(
    Layer.provideMerge(
      McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "fide-mcp-project-sign-in-",
        name: "fide-mcp-project-sign-in",
        environmentDescriptor: {
          environmentId,
          label: "Test",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0",
          capabilities: { repositoryIdentity: false },
        },
        settings: { mcpGatewayEnabled: true },
      }),
    ),
  );
  const layerSignIn = Layer.merge(
    layerSupport,
    Layer.fresh(McpSignIn.layer).pipe(
      Layer.provide(grants.layer),
      Layer.provide(McpProviderSessions.layer),
      Layer.provide(layerSupport),
    ),
  );
  const layer = McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerSignIn,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:project-sign-in",
          thread: {
            threadId,
            providerSessionId: "provider:project-sign-in",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
        HostResources.layer.pipe(
          Layer.provide(NativeTelemetryClient.layerTest()),
          Layer.provide(layerSignIn),
        ),
      ),
    ),
  );
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    yield* toolkit
      .handle("t3_mcp_server_update", {
        projectId: projectA,
        name: "linear",
        server: { url: "https://mcp.linear.app/mcp" },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    const saved = yield* (yield* ServerSettingsService.ServerSettingsService).getSettings;
    assert.deepStrictEqual(
      saved.projectSettingsOverrides[projectA]?.mcpServers?.linear?.transport,
      { type: "http", url: "https://mcp.linear.app/mcp", headers: [] },
    );
    assert.deepStrictEqual(grants.notices, ["linear (requested)"]);
  }).pipe(Effect.provide(layer));
});
