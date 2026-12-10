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
import * as Option from "effect/Option";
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
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide ClientAccessStore, not a forge UI client entry.
import { ClientAccessStore } from "../client/ClientAccessStore.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide ExternalTurnRegistry, not a forge UI client entry.
import { ExternalTurnRegistry } from "../client/ExternalTurnRegistry.ts";
import { UNRESTRICTED_TURN_GATE } from "../turnGate.ts";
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
  refusesDetachedWork: false,
  policy: resolveEffectiveBuiltinPolicy(emptyConfig, null),
  callerProjectId: null,
  inheritExternalScope: () => Effect.void,
  ...overrides,
});

const memoryExternalStore = (initial: ReadonlyArray<ThreadId>) => {
  const marked = new Set<ThreadId>(initial);
  const owners = new Map<ThreadId, string>();
  const scopes = new Map<ThreadId, ReadonlyArray<ProjectId>>();
  const refused = new Set<ThreadId>();
  return {
    marked,
    owners,
    scopes,
    refused,
    layer: Layer.mock(ExternalThreadScopeStore)({
      isExternal: (threadId) => Effect.succeed(marked.has(threadId)),
      getOwner: (threadId) => Effect.succeed(Option.fromNullishOr(owners.get(threadId))),
      isOwnedBy: (threadId, credentialId) =>
        Effect.succeed(marked.has(threadId) && owners.get(threadId) === credentialId),
      markExternal: (threadId, ownerCredentialId) =>
        Effect.sync(() => {
          marked.add(threadId);
          if (ownerCredentialId !== undefined) owners.set(threadId, ownerCredentialId);
        }),
      markScopedProjects: (threadId, projectIds) =>
        Effect.sync(() => {
          scopes.set(threadId, projectIds);
        }),
      getScopedProjects: (threadId) => Effect.succeed(Option.fromNullishOr(scopes.get(threadId))),
      markDetachedWorkRefused: (threadId) => Effect.sync(() => void refused.add(threadId)),
      refusesDetachedWork: (threadId) => Effect.succeed(refused.has(threadId)),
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

  const scoped = boundaryOf({ projectScope: new Set([projectA]) });
  assert.isTrue(checkBuiltinToolCall("fide_thread_read", scoped).allowed);
  assert.isFalse(checkBuiltinToolCall("t3_project_create", scoped).allowed);
  assert.isFalse(checkBuiltinToolCall("fide_project_delete", scoped).allowed);
  // An unclassified built-in tool fails closed once the caller is limited to its project.
  assert.isFalse(checkBuiltinToolCall("t3_unclassified_tool", scoped).allowed);
  assert.isTrue(checkBuiltinToolCall("t3_unclassified_tool", boundaryOf()).allowed);

  // A thread its project setting restricts may still schedule work; its limits carry over.
  assert.isTrue(checkBuiltinToolCall("schedule_task", scoped).allowed);

  const external = boundaryOf({
    projectScope: new Set([projectA]),
    externallyScoped: true,
    refusesDetachedWork: true,
  });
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

  // A whole-environment key can still change agents' tools, but cannot leave work behind it.
  const environmentKey = boundaryOf({ refusesDetachedWork: true });
  assert.isTrue(checkBuiltinToolCall("t3_mcp_server_update", environmentKey).allowed);
  for (const name of [
    "schedule_task",
    "run_scheduled_task_now",
    "list_scheduled_tasks",
    "delete_scheduled_task",
  ]) {
    assert.isFalse(checkBuiltinToolCall(name, environmentKey).allowed, name);
    assert.isTrue(checkBuiltinToolCall(name, scoped).allowed, name);
  }
});

it.effect("refuses other projects, linked environments, and plugin targets under a scope", () =>
  Effect.gen(function* () {
    const scoped = boundaryOf({ projectScope: new Set([projectA]) });
    yield* assertProjectInScope(projectA, scoped);
    assert.strictEqual(
      (yield* assertProjectInScope(projectB, scoped).pipe(Effect.flip)).message,
      "The project was not found.",
    );
    const multi = boundaryOf({ projectScope: new Set([projectA, projectB]) });
    yield* assertProjectInScope(projectA, multi);
    yield* assertProjectInScope(projectB, multi);
    const empty = boundaryOf({ projectScope: new Set() });
    assert.strictEqual(
      (yield* assertProjectInScope(projectA, empty).pipe(Effect.flip)).message,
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
    yield* assertPluginTargetAllowed([projectA, projectB], multi);
    yield* assertPluginTargetAllowed([projectA, projectB], boundaryOf());
    assert.strictEqual(
      (yield* assertPluginTargetAllowed([projectA, projectB], scoped).pipe(Effect.flip)).code,
      "capability_denied",
    );
    const external = boundaryOf({ projectScope: new Set([projectA]), externallyScoped: true });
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
    assert.isFalse(interactive.refusesDetachedWork);

    const restricted = yield* resolve(threadScope(restrictedThread));
    assert.deepStrictEqual(restricted.projectScope, new Set([projectB]));
    assert.isFalse(restricted.externallyScoped);
    assert.isFalse(restricted.refusesDetachedWork);

    const externalBoundary = yield* resolve(threadScope(externalThread));
    assert.deepStrictEqual(externalBoundary.projectScope, new Set([projectA]));
    assert.isTrue(externalBoundary.externallyScoped);
    assert.isTrue(externalBoundary.refusesDetachedWork);

    // A subagent of an external thread is external through its lineage.
    const child = yield* resolve(threadScope(externalChild));
    assert.deepStrictEqual(child.projectScope, new Set([projectA]));
    assert.isTrue(child.externallyScoped);
    assert.isTrue(child.refusesDetachedWork);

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
      projectScope: new Set([projectA, projectB]),
    });
    assert.deepStrictEqual(grant.projectScope, new Set([projectA, projectB]));
    assert.isTrue(grant.refusesDetachedWork);
    const cli = yield* resolve({ ...threadScope(interactiveThread), thread: undefined });
    assert.strictEqual(cli.projectScope, null);
    assert.isFalse(cli.refusesDetachedWork);
    const environmentKey = yield* resolve({
      ...threadScope(interactiveThread),
      thread: undefined,
      keyId: "k-env",
    });
    assert.strictEqual(environmentKey.projectScope, null);
    assert.isTrue(environmentKey.refusesDetachedWork);
  }).pipe(Effect.provide(layer));
});

it.effect("keeps threads a refusing credential starts from leaving work behind them", () => {
  const grantChild = ThreadId.make("thread-grant-child");
  const grantGrandchild = ThreadId.make("thread-grant-grandchild");
  const keyChild = ThreadId.make("thread-environment-key-child");
  const sessionChild = ThreadId.make("thread-session-child");
  const { external, layer } = resolverLayer(
    emptyConfig,
    [
      shellIn(grantChild, projectA),
      shellIn(grantGrandchild, projectA, {
        parentThreadId: grantChild,
        relationshipToParent: "subagent",
        rootThreadId: grantChild,
      }),
      shellIn(keyChild, projectA),
      shellIn(sessionChild, projectA),
    ],
    [],
  );
  return Effect.gen(function* () {
    const resolve = yield* makeProjectBoundaryResolver;
    assert.isDefined(resolve);
    if (resolve === undefined) return;
    const outside = (extra: Partial<McpInvocationContext.McpInvocationScope> = {}) =>
      resolve({ ...threadScope(interactiveThread), thread: undefined, ...extra });

    const grant = yield* outside({ projectScope: new Set([projectA]) });
    const environmentKey = yield* outside({ keyId: "k-env" });
    const session = yield* outside();
    yield* grant.inheritExternalScope(grantChild);
    yield* environmentKey.inheritExternalScope(keyChild);
    yield* session.inheritExternalScope(sessionChild);

    // Neither credential uses own-threads visibility, so none of these threads is external.
    assert.deepStrictEqual([...external.marked], []);
    for (const id of [grantChild, grantGrandchild, keyChild]) {
      const boundary = yield* resolve(threadScope(id));
      assert.isFalse(boundary.externallyScoped, id);
      assert.isTrue(boundary.refusesDetachedWork, id);
    }
    assert.isFalse((yield* resolve(threadScope(sessionChild))).refusesDetachedWork);

    // Project tool settings govern agents in a project; only a project grant answers to them.
    assert.isDefined(grant.policyForProject);
    assert.isUndefined(environmentKey.policyForProject);
    assert.isUndefined(session.policyForProject);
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
          boundaryOf({ projectScope: new Set([projectA]), callerProjectId: projectA }),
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
      Effect.provideService(
        ProjectBoundaryContext,
        boundaryOf({ projectScope: new Set([projectA]) }),
      ),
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
  fakeTool("schedule_task"),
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
      const outsideClient = (
        extra: Partial<McpInvocationContext.McpInvocationScope> = {},
      ): McpInvocationContext.McpInvocationScope => ({
        environmentId: EnvironmentId.make("environment-boundary-test"),
        requestNamespace: "client:outside",
        thread: undefined,
        client: { sessionId: "outside", label: "Outside", access: "full-access" },
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
        ...extra,
      });
      const scopes = new Map<string, McpInvocationContext.McpInvocationScope>([
        ["interactive", threadScope(interactiveThread)],
        ["external", threadScope(externalThread)],
        ["gone", threadScope(ThreadId.make("thread-deleted"))],
        ["whole-environment", outsideClient()],
        [
          "project-a-key",
          outsideClient({
            keyId: "k1",
            projectScope: new Set([projectA]),
            ownThreadsOnly: true,
          }),
        ],
        ["environment-key", outsideClient({ keyId: "k-env", ownThreadsOnly: false })],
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
              schedule_task: reads,
            }),
          ),
          McpHttpServer.layerToolSearch,
        ),
      ).pipe(
        Layer.provide(boundaryLayer),
        // A Fide MCP server refuses to start without the external-run guards' services.
        Layer.provide(Layer.mock(ClientAccessStore)({ onAccessRevoked: () => () => {} })),
        Layer.provide(Layer.mock(ExternalTurnRegistry)({ activePersonalOAuthCount: () => 0 })),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(
          Layer.succeed(McpHttpServer.McpClientAuthenticator, {
            turnGateFor: () => UNRESTRICTED_TURN_GATE,
            authenticate: () => Effect.undefined,
          }),
        ),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
          }),
        ),
        Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-boundary-test-" })),
        Layer.provide(
          Layer.mock(McpSessionRegistry.McpSessionRegistry)({
            resolve: (token) =>
              Effect.succeed(
                scopes.get(token) as McpInvocationContext.McpThreadInvocationScope | undefined,
              ),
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
        "schedule_task",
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
      assert.include(yield* external.call("schedule_task"), "runs later on its own");
      assert.include(yield* external.call("t3_thread_list"), '"ok":true');

      // An outside client with no project limit gets every tool.
      const wholeEnvironment = yield* session("whole-environment");
      assert.deepStrictEqual(yield* wholeEnvironment.listed, [
        "fide_mcp_server_update",
        "fide_plugin_install",
        "fide_thread_list",
        "html_render",
        "schedule_task",
      ]);

      // A key limited to project A follows A's tool settings and cannot change agents' tools.
      const projectKey = yield* session("project-a-key");
      assert.deepStrictEqual(yield* projectKey.listed, ["html_render"]);
      assert.include(yield* projectKey.call("t3_thread_list"), "turned off in Settings");
      assert.include(yield* projectKey.call("t3_mcp_server_update"), "cannot");
      assert.include(yield* projectKey.call("html_render"), '"ok":true');
      assert.include(yield* projectKey.call("schedule_task"), "Environment API keys");

      // A whole-environment key reaches every project, but cannot leave work running after it.
      const environmentKey = yield* session("environment-key");
      assert.deepStrictEqual(yield* environmentKey.listed, [
        "fide_mcp_server_update",
        "fide_plugin_install",
        "fide_thread_list",
        "html_render",
      ]);
      assert.include(yield* environmentKey.call("schedule_task"), "runs later on its own");

      // A thread whose project cannot be read gets nothing.
      const gone = yield* session("gone");
      assert.strictEqual(gone.status, 403);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
