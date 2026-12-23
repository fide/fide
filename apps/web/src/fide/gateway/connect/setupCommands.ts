// Adapted from Executor's MCP setup commands. See LICENSE in this directory.
export function setupCommands(endpoint: string, server: string) {
  const url = "'" + endpoint.replaceAll("'", "'\"'\"'") + "'";
  return {
    openCodeAdd: `opencode mcp add ${server} --url ${url}`,
    openCodeAuth: `opencode mcp auth ${server}`,
    claudeAdd: `claude mcp add --transport http ${server} ${url}`,
    codexAdd: `codex mcp add ${server} --url ${url}`,
    codexAuth: `codex mcp login ${server}`,
    install: `npx add-mcp ${url} --name ${server} -g`,
    prompt: `Add Fide as a remote MCP server named ${server} at ${endpoint} using Streamable HTTP and OAuth. Start sign-in and show me the approval link. After I approve, list the available tools to confirm the connection. If you cannot add the server, show me where to configure it.`,
  };
}
