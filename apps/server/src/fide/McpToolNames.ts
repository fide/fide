import type { FidePluginMcpTool } from "@t3tools/contracts";
import { isUpstreamToolName, toFideToolName } from "@t3tools/shared/fide/agentNames";
import { toFideAgentText } from "@t3tools/shared/fide/agentText";
import * as Effect from "effect/Effect";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Renames tools McpHttpServer's toolkitRegistration already checked.
import { McpSchema, McpServer } from "effect/ai";

const rewriteSchemaText = (schema: unknown): unknown => {
  if (Array.isArray(schema)) return schema.map(rewriteSchemaText);
  if (typeof schema !== "object" || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      (key === "description" || key === "title") && typeof value === "string"
        ? toFideAgentText(value)
        : rewriteSchemaText(value),
    ]),
  );
};

const toFideTool = (tool: McpSchema.Tool) =>
  new McpSchema.Tool({
    ...tool,
    name: toFideToolName(tool.name),
    ...(tool.title === undefined ? {} : { title: toFideAgentText(tool.title) }),
    ...(tool.description === undefined ? {} : { description: toFideAgentText(tool.description) }),
    inputSchema: rewriteSchemaText(tool.inputSchema) as McpSchema.Tool["inputSchema"],
    ...(tool.outputSchema === undefined
      ? {}
      : { outputSchema: rewriteSchemaText(tool.outputSchema) as McpSchema.Tool["outputSchema"] }),
    ...(tool.annotations?.title === undefined
      ? {}
      : { annotations: { ...tool.annotations, title: toFideAgentText(tool.annotations.title) } }),
  });

const builtInToolNames = new Set<string>();
const builtInTools = new Map<string, FidePluginMcpTool>();

/**
 * The names agents see for Fide's own tools, filled in as the MCP server registers them.
 * Plugin tools are registered without this wrapper, so they are never in it.
 */
export const fideBuiltInToolNames = (): ReadonlySet<string> => builtInToolNames;

/** Live Fide-named tool metadata (description + JSON Schema) captured during MCP registration. */
export const fideBuiltInTools = (): ReadonlyMap<string, FidePluginMcpTool> => builtInTools;

/**
 * Agents see `t3_*` tools as `fide_*`, with Fide names in their descriptions. Each renamed tool
 * is also registered under its upstream name, which `McpHttpServer` leaves out of `tools/list`,
 * so internal callers, old provider histories, and stock T3 peers can still call it.
 * Wrap outermost: everything inside keeps keying on upstream names.
 */
export const withFideToolNames = Effect.fn("McpToolNames.withFideToolNames")(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const fideServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.McpServer.addTool")(function* (
      options: Parameters<McpServer.McpServer["Service"]["addTool"]>[0],
    ) {
      const tool = toFideTool(options.tool);
      builtInToolNames.add(tool.name);
      builtInTools.set(tool.name, {
        name: tool.name,
        modelName: tool.name,
        ...(tool.description === undefined ? {} : { description: tool.description }),
        ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
      });
      // oxlint-disable-next-line t3code/no-raw-mcp-registration -- Same checked handler, Fide name.
      yield* server.addTool({ ...options, tool });
      // oxlint-disable-next-line t3code/no-raw-mcp-registration -- The checked registration, unchanged.
      if (isUpstreamToolName(options.tool.name)) yield* server.addTool(options);
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, fideServer));
});
