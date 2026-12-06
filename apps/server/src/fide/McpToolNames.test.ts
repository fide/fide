import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import { withFideToolNames } from "./McpToolNames.ts";

const makeTool = (name: string) =>
  new McpSchema.Tool({
    name,
    description:
      "Read a thread with t3_thread_read. See mcp__t3-code__t3_thread_list and t3_code_runtime.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "From t3_thread_list" } },
    },
  });

const register = (names: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const added: Array<McpSchema.Tool> = [];
    // Only `addTool` is exercised; the wrapper spreads the rest through untouched.
    const server = Layer.succeed(McpServer.McpServer)({
      addTool: (options: { readonly tool: McpSchema.Tool }) =>
        Effect.sync(() => void added.push(options.tool)),
    } as unknown as McpServer.McpServer["Service"]);
    yield* withFideToolNames(
      Effect.gen(function* () {
        const registry = yield* McpServer.McpServer;
        for (const name of names) {
          // oxlint-disable-next-line t3code/no-raw-mcp-registration -- A stand-in registry, not /mcp.
          yield* registry.addTool({
            tool: makeTool(name),
            annotations: Context.empty(),
            handle: () => Effect.die("unused"),
          });
        }
      }),
    ).pipe(Effect.provide(server));
    return added;
  });

it.effect("registers a t3_ tool under its Fide name and keeps the upstream name callable", () =>
  Effect.gen(function* () {
    const added = yield* register(["t3_thread_read", "delegate_task"]);
    expect(added.map((tool) => tool.name)).toEqual([
      "fide_thread_read",
      "t3_thread_read",
      "delegate_task",
    ]);
  }),
);

it.effect("rewrites tool names in descriptions of the Fide registration only", () =>
  Effect.gen(function* () {
    const [fide, upstream] = yield* register(["t3_thread_read"]);
    expect(fide!.description).toBe(
      "Read a thread with fide_thread_read. See mcp__fide__fide_thread_list and t3_code_runtime.",
    );
    expect(
      (fide!.inputSchema as unknown as { properties: { id: { description: string } } }).properties
        .id.description,
    ).toBe("From fide_thread_list");
    expect(upstream!.description).toContain("t3_thread_read");
  }),
);

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

it.effect("runs one handler for a call under the Fide name or the upstream name", () =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    yield* withFideToolNames(
      Effect.gen(function* () {
        const registry = yield* McpServer.McpServer;
        // oxlint-disable-next-line t3code/no-raw-mcp-registration -- A stand-in registry, not /mcp.
        yield* registry.addTool({
          tool: makeTool("t3_thread_read"),
          annotations: Context.empty(),
          handle: () =>
            Effect.sync(() => {
              calls.push("read");
              return new McpSchema.CallToolResult({ content: [] });
            }),
        });
      }),
    );
    const server = yield* McpServer.McpServer;
    for (const name of ["fide_thread_read", "t3_thread_read"]) {
      const result = yield* server
        .callTool({ name, arguments: {} })
        .pipe(Effect.provideService(McpSchema.McpServerClient, client));
      expect(result.isError, name).not.toBe(true);
    }
    expect(calls).toEqual(["read", "read"]);
  }).pipe(Effect.provide(McpServer.McpServer.layer)),
);
