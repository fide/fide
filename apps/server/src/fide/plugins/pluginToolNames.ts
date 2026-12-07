import { FIDE_MCP_SERVER_NAME } from "@t3tools/shared/fide/agentNames";

/**
 * Fide's built-in tool names never contain `__`, so `<plugin>__<tool>` can't collide with
 * them, and Claude's allowlist of built-in tools leaves plugin tools to its normal approval.
 */
export const pluginToolName = (plugin: string, tool: string) => `${plugin}__${tool}`;

/** Whether `name` is a plugin's tool, which its plugin's settings govern, not a built-in one. */
export const isPluginToolName = (name: string) => name.indexOf("__") > 0;

/**
 * A plugin's MCP App view calls tools by the names its own server gives them. When the view was
 * opened by a plugin tool on Fide's server, those calls go to that plugin's prefixed tools.
 */
export const toolForAppView = (
  app: { readonly server: string; readonly tool: string },
  name: string,
): string => {
  if (app.server !== FIDE_MCP_SERVER_NAME) return name;
  const separator = app.tool.indexOf("__");
  return separator <= 0 ? name : pluginToolName(app.tool.slice(0, separator), name);
};
