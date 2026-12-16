import { expect, it } from "@effect/vitest";
import { EnvironmentId, OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectBoundaryContext, unrestrictedPolicy } from "./ProjectBoundaryGuard.ts";

/** A service double holding only the members a test reaches. */
const stub = <I, S>(service: Context.Key<I, S>, implementation: Partial<S>): Layer.Layer<I> =>
  Layer.succeed(service, implementation as S);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const probe = {
  success: Schema.Struct({ ran: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
};
const ProbeToolkit = Toolkit.make(Tool.make("writes_owner_work", probe));
const ran = Effect.succeed({ ran: "ran" });
const layerProbeHandlers = McpToolAccess.toLayer(ProbeToolkit, {
  writes_owner_work: McpToolAccess.writesOwnerWork("drive owner work", () => ran),
});

const fullAccessClient: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "client:session",
  thread: undefined,
  client: { sessionId: "session", label: "Claude Code", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
};

const decodeOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([Schema.Struct({ ran: Schema.String }), Schema.Struct({ code: Schema.String })]),
  ),
);

const call = (tool: string, scope: McpInvocationContext.McpInvocationScope) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: tool, arguments: {} })),
    Effect.flatMap(({ content }) =>
      decodeOutcome(content.map((part) => (part.type === "text" ? part.text : "")).join("")),
    ),
    Effect.map((outcome) => ("code" in outcome ? outcome.code : outcome.ran)),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

const shells = new Map([
  [ThreadId.make("thread:full-access"), liveThreadShell(ThreadId.make("thread:full-access"))],
]);

const probeServer = (threads: Layer.Layer<ThreadManagement.ThreadManagementService>) =>
  McpHttpServer.toolkitRegistration(ProbeToolkit, layerProbeHandlers).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(threads),
  );

it.effect("refuses owner work to a caller whose limits would not carry over to it", () =>
  Effect.gen(function* () {
    const withBoundary = (refusesDetachedWork: boolean) =>
      call("writes_owner_work", fullAccessClient).pipe(
        Effect.provideService(ProjectBoundaryContext, {
          projectScope: null,
          externallyScoped: false,
          refusesDetachedWork,
          policy: unrestrictedPolicy,
          callerProjectId: null,
          inheritExternalScope: () => Effect.void,
        }),
      );
    expect(yield* withBoundary(false)).toBe("ran");
    expect(yield* withBoundary(true)).toBe("capability_denied");
  }).pipe(
    Effect.provide(
      probeServer(
        stub(ThreadManagement.ThreadManagementService, {
          getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
        }),
      ),
    ),
  ),
);
