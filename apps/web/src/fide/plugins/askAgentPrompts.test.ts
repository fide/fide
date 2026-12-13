import { describe, expect, it } from "vite-plus/test";

import {
  buildEditPluginFilePrompt,
  buildEditPluginViewPrompt,
  buildEditSkillPrompt,
  buildFixMcpServerPrompt,
  buildFixNativeConfigPrompt,
} from "./askAgentPrompts";

const expectClean = (prompt: string) => {
  expect(prompt).not.toContain("undefined");
  expect(prompt).not.toMatch(/\n\n\n/);
  expect(prompt).toBe(prompt.trim());
};

describe("ask agent prompts", () => {
  it("names the unreadable provider config and its error", () => {
    const prompt = buildFixNativeConfigPrompt({
      providerLabel: "Claude",
      filePath: "/home/me/.claude.json",
      message: "Unexpected token } in JSON at position 12",
    });
    expect(prompt).toContain("Claude");
    expect(prompt).toContain("`/home/me/.claude.json`");
    expect(prompt).toContain("Unexpected token } in JSON at position 12");
    expect(prompt).toContain("Inspect the relevant files first");
    expectClean(prompt);
  });

  it("describes a failing plugin server with what it runs", () => {
    const prompt = buildFixMcpServerPrompt({
      kind: "plugin",
      name: "itinerary",
      pluginName: "travel",
      transportSummary: "node ./server.js",
      problem: "spawn node ENOENT",
    });
    expect(prompt).toContain("`itinerary`");
    expect(prompt).toContain("plugin `travel`");
    expect(prompt).toContain("Runs: `node ./server.js`");
    expect(prompt).toContain("Error: spawn node ENOENT");
    expect(prompt).toContain("Ask me before deleting anything");
    expectClean(prompt);
  });

  it("leaves out details a server doesn't have", () => {
    const prompt = buildFixMcpServerPrompt({
      kind: "standalone",
      name: "linear",
      problem: "401 Unauthorized",
    });
    expect(prompt).not.toContain("Runs:");
    expect(prompt).not.toContain("Config file:");
    expect(prompt).toContain("Error: 401 Unauthorized");
    expectClean(prompt);

    const native = buildFixMcpServerPrompt({
      kind: "native",
      name: "github",
      filePath: "/repo/.mcp.json",
      problem: "timed out",
    });
    expect(native).toContain("Config file: `/repo/.mcp.json`");
    expectClean(native);
  });

  it("asks before editing a skill or plugin file", () => {
    const skill = buildEditSkillPrompt({
      name: "deploy",
      skillPath: "/repo/skills/deploy/SKILL.md",
    });
    expect(skill).toContain("`deploy`");
    expect(skill).toContain("`/repo/skills/deploy/SKILL.md`");
    expect(skill).toContain("ask me what I'd like to change before editing");
    expectClean(skill);

    const file = buildEditPluginFilePrompt({
      pluginName: "travel",
      root: "/plugins/travel",
      filePath: "skills/plan/SKILL.md",
    });
    expect(file).toContain("`skills/plan/SKILL.md`");
    expect(file).toContain("`travel`");
    expect(file).toContain("`/plugins/travel`");
    expect(file).toContain("before editing");
    expectClean(file);
  });

  it("builds a plugin view editing prompt with rebuild and local-folder context", () => {
    const local = buildEditPluginViewPrompt({
      pluginName: "dice",
      viewTitle: "Dice & coins",
      root: "/plugins/dice",
      entry: "views/index.html",
      localFolder: true,
    });
    expect(local).toContain('"Dice & coins"');
    expect(local).toContain("`dice`");
    expect(local).toContain("`/plugins/dice`");
    expect(local).toContain("`views/index.html`");
    expect(local).toContain("local folder");
    expectClean(local);

    const managed = buildEditPluginViewPrompt({
      pluginName: "dice",
      viewTitle: "Dice & coins",
      root: "/state/plugins/dice",
      localFolder: false,
    });
    expect(managed).not.toContain("local folder");
    expectClean(managed);
  });
});
