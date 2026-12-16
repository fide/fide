import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type MilestoneEvent,
  MilestoneId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as SessionStore from "../../auth/SessionStore.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide ClientAccessStore, not a forge UI client entry.
import { ClientAccessStore } from "../client/ClientAccessStore.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide ExternalTurnRegistry, not a forge UI client entry.
import { ExternalTurnRegistry } from "../client/ExternalTurnRegistry.ts";
import { BuiltinToolPolicyStore } from "../mcp/BuiltinToolPolicyStore.ts";
import { ExternalThreadScopeStore } from "../mcp/ExternalThreadScopeStore.ts";
import { UNRESTRICTED_TURN_GATE } from "../turnGate.ts";

/** A service double holding only the members a test reaches. */
const stub = <I, S>(service: Context.Key<I, S>, implementation: Partial<S>): Layer.Layer<I> =>
  Layer.succeed(service, implementation as S);

const environmentId = EnvironmentId.make("environment-milestone-events-test");
const clientToken = "clientTokenWithoutDots";
const keyToken = "keyTokenWithoutDots";
const scopes: Record<string, McpInvocationContext.McpInvocationScope> = {
  [clientToken]: {
    environmentId,
    requestNamespace: "client-session",
    thread: undefined,
    client: { sessionId: "client-session", label: "Bot", access: "read-only" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  },
  // An Environment API key limited to project:a and the threads it started.
  [keyToken]: {
    environmentId,
    requestNamespace: "client:key-1",
    thread: undefined,
    client: { sessionId: "key-1", label: "Key", access: "read-only" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
    keyId: "k1",
    projectScope: new Set([ProjectId.make("project:a")]),
    ownThreadsOnly: true,
  },
};

const settled = (
  id: string,
  options: { readonly project?: string; readonly at?: string } = {},
): MilestoneEvent => ({
  id: MilestoneId.make(id),
  type: "thread.run_settled",
  occurredAt: options.at ?? "1970-01-01T00:00:00.000Z",
  projectId: ProjectId.make(options.project ?? "project:a"),
  threadId: ThreadId.make(`thread:${id}`),
  parentThreadId: null,
  actor: { type: "agent" },
  isSubagentChild: false,
  runId: RunId.make(`run:${id}`),
  outcome: "completed",
});

type JsonRpcResponse = {
  readonly result?: Record<string, any>;
};

/**
 * Fide's project boundary stores, so `/mcp` resolves each caller's boundary. `ownedByKey` lists
 * the threads key `k1` started.
 */
const layerFideBoundary = (ownedByKey: ReadonlyArray<string>) =>
  Layer.mergeAll(
    stub(BuiltinToolPolicyStore, {
      get: () => Effect.succeed({ environment: {}, projects: {} }),
    }),
    stub(ExternalThreadScopeStore, {
      isOwnedBy: (threadId, credentialId) =>
        Effect.succeed(credentialId === "key:k1" && ownedByKey.includes(threadId)),
    }),
    stub(ProjectionStore.ProjectionStoreV2, {}),
    stub(ClientAccessStore, {
      onAccessRevoked: () => () => {},
      lookupKey: () =>
        Effect.succeedSome({
          id: "k1",
          name: "Key",
          prefix: "fide_key_k1_",
          enabled: true,
          scope: { kind: "environment" as const },
          threadVisibility: "own-threads" as const,
          accessLevel: "auto" as const,
          protocols: ["mcp" as const],
          turnLimitSeconds: 600,
          allowedOrigins: [],
          createdAt: "2026-12-07T00:00:00.000Z",
        }),
    }),
    stub(ExternalTurnRegistry, { activePersonalOAuthCount: () => 0 }),
  );

const serve = (ownedByKey: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* HttpRouter.serve(
      McpHttpServer.layerMcpTransport(McpHttpServer.layerMilestoneEvents).pipe(
        Layer.provide(ServerSettings.layerTest({ workflowsEnabled: true })),
        Layer.provide(layerFideBoundary(ownedByKey)),
        Layer.provide(
          Layer.succeed(McpHttpServer.McpClientAuthenticator, {
            turnGateFor: () => UNRESTRICTED_TURN_GATE,
            authenticate: () => Effect.undefined,
          }),
        ),
        Layer.provide(
          stub(SessionStore.SessionStore, {
            cookieName: "t3-session",
            legacyCookieName: undefined,
            awaitInvalidation: () => Effect.never,
          }),
        ),
        Layer.provide(
          stub(McpSessionRegistry.McpSessionRegistry, {
            resolve: (presented) =>
              Effect.succeed(scopes[presented] as McpInvocationContext.McpThreadInvocationScope),
          }),
        ),
      ),
      { disableListenLog: true, disableLogger: true },
    ).pipe(Layer.build);
    const http = yield* HttpClient.HttpClient;
    const poll = (args: Record<string, unknown>, token = clientToken) =>
      http
        .post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
            "mcp-method": "events/poll",
            "mcp-protocol-version": "2026-07-28",
            "mcp-name": "thread.run_settled",
          },
          body: HttpBody.text(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "events/poll",
              params: {
                name: "thread.run_settled",
                ...args,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {
                    extensions: { "io.modelcontextprotocol/events": {} },
                  },
                  "io.modelcontextprotocol/clientInfo": { name: "bot", version: "1.0.0" },
                },
              },
            }),
            "application/json",
          ),
        })
        .pipe(
          Effect.flatMap((response) => response.json),
          Effect.map((body) => (body as JsonRpcResponse).result!),
          Effect.map((result) => ({
            cursor: result.cursor as string,
            ids: (result.events as ReadonlyArray<{ data: { id: string } }>).map(
              (event) => event.data.id,
            ),
          })),
        );
    return { poll };
  });

const layerTest = Layer.mergeAll(
  MilestoneHub.layer,
  NodeHttpServer.layerTest,
  NodeCrypto.layerMac,
  NodeCrypto.layerDigest,
);

it.effect("shows a project-limited key only its projects' milestones on threads it started", () =>
  Effect.gen(function* () {
    const hub = yield* MilestoneHub.MilestoneHub;
    const { poll } = yield* serve(["thread:own", "thread:elsewhere"]);

    const bootstrap = yield* poll({ cursor: null });
    yield* hub.publish(settled("own"));
    yield* hub.publish(settled("other"));
    yield* hub.publish(settled("elsewhere", { project: "project:b" }));

    // An unlimited client sees every milestone.
    expect(yield* poll({ cursor: bootstrap.cursor })).toMatchObject({
      ids: ["own", "other", "elsewhere"],
    });
    // The key sees neither another credential's thread nor its own thread in another project,
    // even when it asks for that project by name.
    expect(yield* poll({ cursor: bootstrap.cursor }, keyToken)).toMatchObject({ ids: ["own"] });
    expect(
      yield* poll({ cursor: bootstrap.cursor, arguments: { projectIds: ["project:b"] } }, keyToken),
    ).toMatchObject({ ids: [] });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
