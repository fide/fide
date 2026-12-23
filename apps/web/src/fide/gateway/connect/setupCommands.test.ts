import { expect, it } from "vite-plus/test";
import { connectionServerName } from "../manageProjects.logic";
import { setupCommands } from "./setupCommands";

it("keeps every setup method scoped to the same URL and server", () => {
  const endpoint = "https://gateway.example/mcp?connection=abc";
  const name = connectionServerName("team", "abc");
  const commands = setupCommands(endpoint, name);
  for (const text of Object.values(commands)) expect(text).toContain(name);
  for (const text of [
    commands.codexAdd,
    commands.claudeAdd,
    commands.openCodeAdd,
    commands.install,
    commands.prompt,
  ])
    expect(text).toContain(endpoint);
  expect(commands.codexAuth).toBe("codex mcp login " + name);
  expect(name).not.toBe(connectionServerName("team", null));
});
it("quotes shell metacharacters in the endpoint", () => {
  expect(setupCommands("https://gateway.example/mcp?a='&b=$HOME", "fide").install).toBe(
    `npx add-mcp 'https://gateway.example/mcp?a='"'"'&b=$HOME' --name fide -g`,
  );
});
