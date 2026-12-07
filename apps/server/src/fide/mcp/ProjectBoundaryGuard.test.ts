import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  type FideBuiltinToolsConfig,
  type OrchestrationV2ThreadShell,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import { readThread, resolveProjectId } from "../../mcp/threadAccess.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { resolveEffectiveBuiltinPolicy } from "./BuiltinToolPolicy.ts";
import { BuiltinToolPolicyStore } from "./BuiltinToolPolicyStore.ts";
import { ExternalThreadScopeStore } from "./ExternalThreadScopeStore.ts";
import {
  type ProjectBoundary,
  ProjectBoundaryContext,
  assertNoEnvironmentForwarding,
  assertPluginTargetAllowed,
  assertProjectInScope,
  checkBuiltinToolCall,
} from "./ProjectBoundaryGuard.ts";
import { makeProjectBoundaryResolver } from "./ProjectBoundaryResolver.ts";

const environmentId = EnvironmentId.make("environment-boundary-test");
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const externalThread = ThreadId.make("thread-external");
const externalChild = ThreadId.make("thread-external-child");
const interactiveThread = ThreadId.make("thread-interactive");
const restrictedThread = ThreadId.make("thread-restricted");
const otherProjectThread = ThreadId.make("thread-other-project");

const emptyConfig: FideBuiltinToolsConfig = { environment: {}, projects: {} };

const shellIn = (
  id: ThreadId,
  projectId: ProjectId,
  lineage: Partial<OrchestrationV2ThreadShell["lineage"]> = {},
): OrchestrationV2ThreadShell => {
  const shell = liveThreadShell(id);
  return { ...shell, projectId, lineage: { ...shell.lineage, ...lineage } };
};

const boundaryOf = (overrides: Partial<ProjectBoundary> = {}): ProjectBoundary => ({
  projectScope: null,
  externallyScoped: false,
  policy: resolveEffectiveBuiltinPolicy(emptyConfig, null),
  callerProjectId: null,
  inheritExternalScope: () => Effect.void,
  ...overrides,
});

const memoryExternalStore = (initial: ReadonlyArray<ThreadId>) => {
  const marked = new Set<ThreadId>(initial);
  return {
    marked,
    layer: Layer.mock(ExternalThreadScopeStore)({
      isExternal: (threadId) => Effect.succeed(marked.has(threadId)),
      markExternal: (threadId) => Effect.sync(() => void marked.add(threadId)),
    }),
  };
};

const threadScope = (threadId: ThreadId): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId,
  requestNamespace: threadId,
  thread: {
    threadId,
    providerSessionId: threadId,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

it("checks t3_* aliases, Fide names, and plugin tools against the same policy", () => {
  const threadsOff = boundaryOf({
    policy: resolveEffectiveBuiltinPolicy(
      { environment: { disabledGroups: ["threads"] }, projects: {} },
      projectA,
    ),
  });
  assert.isFalse(checkBuiltinToolCall("fide_thread_list", threadsOff).allowed);
  assert.isFalse(checkBuiltinToolCall("t3_thread_list", threadsOff).allowed);
  assert.isTrue(checkBuiltinToolCall("tool_call", threadsOff).allowed);
  assert.isTrue(checkBuiltinToolCall("linear__save_issue", threadsOff).allowed);

  const scoped = boundaryOf({ projectScope: projectA });
  assert.isTrue(checkBuiltinToolCall("fide_thread_read", scoped).allowed);
  assert.isFalse(checkBuiltinToolCall("t3_project_create", scoped).allowed);
  assert.isFalse(checkBuiltinToolCall("fide_project_delete", scoped).allowed);
  // An unclassified built-in tool fails closed once the caller is limited to its project.
  assert.isFalse(checkBuiltinToolCall("t3_unclassified_tool", scoped).allowed);
  assert.isTrue(checkBuiltinToolCall("t3_unclassified_tool", boundaryOf()).allowed);

  const external = boundaryOf({ projectScope: projectA, externallyScoped: true });
  for (const name of [
    "fide_plugin_install",
    "fide_plugin_set_enabled",
    "fide_mcp_server_update",
    "t3_mcp_server_update",
    "schedule_task",
    "run_scheduled_task_now",
  ]) {
    assert.isFalse(checkBuiltinToolCall(name, external).allowed, name);
  }
  assert.isTrue(checkBuiltinToolCall("fide_plugin_list", external).allowed);
});

it.effect("refuses other projects, linked environments, and plugin targets under a scope", () =>
  Effect.gen(function* () {
    const scoped = boundaryOf({ projectScope: projectA });
    yield* assertProjectInScope(projectA, scoped);
    assert.strictEqual(
      (yield* assertProjectInScope(projectB, scoped).pipe(Effect.flip)).message,
      "The project was not found.",
    );
    yield* assertProjectInScope(projectB, boundaryOf());

    yield* assertNoEnvironmentForwarding(undefined, scoped);
    yield* assertNoEnvironmentForwarding(EnvironmentId.make("peer"), boundaryOf());
    assert.strictEqual(
      (yield* assertNoEnvironmentForwarding(EnvironmentId.make("peer"), scoped).pipe(Effect.flip))
        .code,
      "capability_denied",
    );

    yield* assertPluginTargetAllowed([projectA], scoped);
    yield* assertPluginTargetAllowed([projectA, projectB], boundaryOf());
    assert.strictEqual(
      (yield* assertPluginTargetAllowed([projectA, projectB], scoped).pipe(Effect.flip)).code,
      "capability_denied",
    );
    const external = boundaryOf({ projectScope: projectA, externallyScoped: true });
    assert.strictEqual(
      (yield* assertPluginTargetAllowed([projectA], external).pipe(Effect.flip)).code,
      "capability_denied",
    );
  }),
);

const resolverLayer = (
  config: FideBuiltinToolsConfig,
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  marked: ReadonlyArray<ThreadId>,
) => {
  const external = memoryExternalStore(marked);
  return {
    external,
    layer: Layer.mergeAll(
      Layer.mock(BuiltinToolPolicyStore)({ get: () => Effect.succeed(config) }),
      external.layer,
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadShell: (threadId) =>
          Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
      }),
    ),
  };
};

it.effect("resolves each caller's project fresh and fails closed when it cannot", () => {
  const { external, layer } = resolverLayer(
    {
      environment: {},
      projects: { [projectB]: { restrictToProject: true } },
    },
    [
      shellIn(interactiveThread, projectA),
      shellIn(restrictedThread, projectB),
      shellIn(externalThread, projectA),
      shellIn(externalChild, projectA, {
        parentThreadId: externalThread,
        relationshipToParent: "subagent",
        rootThreadId: externalThread,
      }),
    ],
    [externalThread],
  );
  return Effect.gen(function* () {
    const resolve = yield* makeProjectBoundaryResolver;
    assert.isDefined(resolve);
    if (resolve === undefined) return;

    const interactive = yield* resolve(threadScope(interactiveThread));
    assert.strictEqual(interactive.projectScope, null);
    assert.strictEqual(interactive.callerProjectId, projectA);
    assert.isFalse(interactive.externallyScoped);

    const restricted = yield* resolve(threadScope(restrictedThread));
    assert.strictEqual(restricted.projectScope, projectB);
    assert.isFalse(restricted.externallyScoped);

    const externalBoundary = yield* resolve(threadScope(externalThread));
    assert.strictEqual(externalBoundary.projectScope, projectA);
    assert.isTrue(externalBoundary.externallyScoped);

    // A subagent of an external thread is external through its lineage.
    const child = yield* resolve(threadScope(externalChild));
    assert.strictEqual(child.projectScope, projectA);
    assert.isTrue(child.externallyScoped);

    // Threads an external thread starts are marked before they run; others are not.
    const launched = ThreadId.make("thread-launched");
    yield* externalBoundary.inheritExternalScope(launched);
    yield* interactive.inheritExternalScope(ThreadId.make("thread-interactive-child"));
    assert.deepStrictEqual([...external.marked].sort(), [externalThread, launched].sort());

    const missing = yield* resolve(threadScope(ThreadId.make("thread-missing"))).pipe(Effect.flip);
    assert.strictEqual(missing._tag, "ProjectBoundaryUnresolved");

    const grant = yield* resolve({
      ...threadScope(interactiveThread),
      thread: undefined,
      projectScope: projectB,
    });
    assert.strictEqual(grant.projectScope, projectB);
    const cli = yield* resolve({ ...threadScope(interactiveThread), thread: undefined });
    assert.strictEqual(cli.projectScope, null);
  }).pipe(Effect.provide(layer));
});

it.effect("hides other projects' threads behind the same answer as a missing thread", () =>
  Effect.gen(function* () {
    const read = (threadId: ThreadId) =>
      readThread(threadId).pipe(
        Effect.flip,
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          threadScope(externalThread),
        ),
        Effect.provideService(
          ProjectBoundaryContext,
          boundaryOf({ projectScope: projectA, callerProjectId: projectA }),
        ),
        Effect.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(
                id === externalThread
                  ? shellIn(externalThread, projectA)
                  : id === otherProjectThread
                    ? shellIn(otherProjectThread, projectB)
                    : // A bare id would otherwise be pointed at this thread.
                      id === ThreadId.make("mcp:bare-id")
                      ? shellIn(id, projectB)
                      : null,
              ),
          }),
        ),
      );
    const crossProject = yield* read(otherProjectThread);
    const missing = yield* read(ThreadId.make("thread-nowhere"));
    const hinted = yield* read(ThreadId.make("bare-id"));
    for (const error of [crossProject, missing, hinted]) {
      assert.instanceOf(error, OrchestratorMcpFailure);
      assert.strictEqual(error.code, "thread_not_found");
      assert.strictEqual(error.message, "The thread was not found.");
    }

    const projectError = yield* resolveProjectId(
      {
        scope: threadScope(externalThread),
        threads: {} as never,
        caller: shellIn(externalThread, projectA),
        limits: { runtimeMode: "full-access", interactionMode: "default" },
      },
      projectB,
    ).pipe(
      Effect.flip,
      Effect.provideService(ProjectBoundaryContext, boundaryOf({ projectScope: projectA })),
    );
    assert.strictEqual(projectError.message, "The project was not found.");
  }),
);

const ok = Schema.Struct({ ok: Schema.Boolean });
const fakeTool = (name: string) =>
  Tool.make(name, {
    description: `Fake ${name}.`,
    success: ok,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
  });
const FakeBuiltins = Toolkit.make(
  fakeTool("t3_thread_list"),
  fakeTool("t3_mcp_server_update"),
  fakeTool("fide_plugin_install"),
  fakeTool("html_render"),
);

it.effect("gates /mcp listings, direct calls, aliases, and tool_call by the boundary", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const reads = McpToolAccess.reads(() => Effect.succeed({ ok: true }));
      const { layer: boundaryLayer } = resolverLayer(
        { environment: {}, projects: { [projectA]: { disabledGroups: ["threads"] } } },
        [shellIn(interactiveThread, projectA), shellIn(externalThread, projectB)],
        [externalThread],
      );
      const scopes = new Map<string, McpInvocationContext.McpThreadInvocationScope>([
        ["interactive", threadScope(interactiveThread)],
        ["external", threadScope(externalThread)],
        ["gone", threadScope(ThreadId.make("thread-deleted"))],
      ]);
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.toolkitRegistration(
            FakeBuiltins,
            McpToolAccess.toLayer(FakeBuiltins, {
              t3_thread_list: reads,
              t3_mcp_server_update: reads,
              fide_plugin_install: reads,
              html_render: reads,
            }),
          ),
          McpHttpServer.layerToolSearch,
        ),
      ).pipe(
        Layer.provide(boundaryLayer),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
          }),
        ),
        Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-boundary-test-" })),
        Layer.provide(
          Layer.mock(McpSessionRegistry.McpSessionRegistry)({
            resolve: (token) => Effect.succeed(scopes.get(token)),
          }),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const session = Effect.fnUntraced(function* (token: string) {
        const headers = {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        };
        const initialize = yield* httpClient.post("/mcp", {
          headers,
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
            "application/json",
          ),
        });
        const sessionId = initialize.headers["mcp-session-id"];
        const rpc = (method: string, params: object) =>
          httpClient
            .post("/mcp", {
              headers: {
                ...headers,
                ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
                "mcp-protocol-version": "2025-06-18",
              },
              body: HttpBody.text(
                JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                "application/json",
              ),
            })
            .pipe(Effect.flatMap((response) => response.text));
        return {
          status: initialize.status,
          listed: rpc("tools/list", {}).pipe(
            Effect.map((text) =>
              (
                JSON.parse(text) as { result: { tools: ReadonlyArray<{ name: string }> } }
              ).result.tools
                .map((listed) => listed.name)
                .sort(),
            ),
          ),
          call: (name: string, args: object = {}) => rpc("tools/call", { name, arguments: args }),
        };
      });

      const interactive = yield* session("interactive");
      assert.deepStrictEqual(yield* interactive.listed, [
        "fide_mcp_server_update",
        "fide_plugin_install",
        "html_render",
      ]);
      for (const text of [
        yield* interactive.call("fide_thread_list"),
        yield* interactive.call("t3_thread_list"),
        yield* interactive.call("tool_call", { name: "t3_thread_list", arguments: {} }),
      ]) {
        assert.include(text, "turned off in Settings");
      }
      assert.include(yield* interactive.call("html_render"), '"ok":true');

      // Project B leaves threads on, but an external thread may not change agents' tools.
      const external = yield* session("external");
      assert.deepStrictEqual(yield* external.listed, ["fide_thread_list", "html_render"]);
      for (const name of [
        "fide_plugin_install",
        "fide_mcp_server_update",
        "t3_mcp_server_update",
      ]) {
        assert.include(yield* external.call(name), "A2A and Client SDK threads cannot");
      }
      assert.include(yield* external.call("t3_thread_list"), '"ok":true');

      // A thread whose project cannot be read gets nothing.
      const gone = yield* session("gone");
      assert.strictEqual(gone.status, 403);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
