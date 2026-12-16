import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import { FEEDBACK_CLI_CLIENT_LABEL } from "../../feedback/FeedbackReport.ts";
import * as Feedback from "../../feedback/FeedbackService.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import * as FeedbackHandlers from "../../mcp/toolkits/feedback/handlers.ts";
import { FeedbackToolkit } from "../../mcp/toolkits/feedback/tools.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { UNRESTRICTED_TURN_GATE } from "../turnGate.ts";

/** A service double holding only the members a test reaches. */
const stub = <I, S>(service: Context.Key<I, S>, implementation: Partial<S>): Layer.Layer<I> =>
  Layer.succeed(service, implementation as S);

const environmentId = EnvironmentId.make("environment-mcp-test");

it.effect("lists only the Fide feedback tool name but still answers the upstream one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const agentScope: McpInvocationContext.McpThreadInvocationScope = {
        environmentId,
        requestNamespace: "agentToken",
        thread: {
          threadId: ThreadId.make("thread-feedback"),
          providerSessionId: "agentToken",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const cliScope: McpInvocationContext.McpInvocationScope = {
        environmentId,
        requestNamespace: "cliToken",
        thread: undefined,
        client: { sessionId: "cli", label: FEEDBACK_CLI_CLIENT_LABEL, access: "full-access" },
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const settingsContext = yield* Layer.build(
        ServerSettings.layerTest({ agentFeedback: { mode: "on-request" } }),
      );
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.toolkitRegistration(FeedbackToolkit, FeedbackHandlers.layer),
          McpHttpServer.layerToolSearch,
        ),
      ).pipe(
        Layer.provide(Layer.succeedContext(settingsContext)),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(stub(Feedback.FeedbackService, {})),
        Layer.provide(
          stub(McpSessionRegistry.McpSessionRegistry, {
            resolve: (token) => Effect.succeed(token === "agentToken" ? agentScope : undefined),
          }),
        ),
        Layer.provide(
          Layer.succeed(McpHttpServer.McpClientAuthenticator)({
            turnGateFor: () => UNRESTRICTED_TURN_GATE,
            authenticate: (request) =>
              Effect.succeed(
                request.headers.authorization === "Bearer cliToken" ? cliScope : undefined,
              ),
          }),
        ),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const rpc = (token: string, method: string, params: object) =>
        Effect.gen(function* () {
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
          const response = yield* httpClient.post("/mcp", {
            headers: {
              ...headers,
              "mcp-session-id": initialize.headers["mcp-session-id"]!,
              "mcp-protocol-version": "2025-06-18",
            },
            body: HttpBody.text(
              JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
              "application/json",
            ),
          });
          return (yield* response.json) as {
            readonly result?: { readonly tools?: ReadonlyArray<{ readonly name: string }> };
            readonly error?: unknown;
          };
        });
      const listed = (token: string) =>
        rpc(token, "tools/list", {}).pipe(
          Effect.map((body) => body.result?.tools?.map((tool) => tool.name)),
        );
      const report = (token: string, name: string) =>
        rpc(token, "tools/call", {
          name,
          arguments: { kind: "bug", subject: "", expected: "a", actual: "b", workaround: "" },
        });

      for (const token of ["agentToken", "cliToken"]) {
        // The upstream name still answers, but only the Fide name is listed.
        expect(yield* listed(token)).toEqual(["fide_feedback"]);
        for (const name of ["t3_feedback", "fide_feedback"]) {
          expect(JSON.stringify((yield* report(token, name)).error ?? null)).not.toContain(
            "not found",
          );
        }
      }
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
