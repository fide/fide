import { expect, it } from "vite-plus/test";
import { newAppPrompt } from "./newAppPrompt";

const base = { workspace: "Acme", endpoint: "https://gateway.example.com/mcp" };

it("tells the agent what to build and where", () => {
  const prompt = newAppPrompt({ ...base, description: "  Summarize my issues. " });
  expect(prompt).toContain('"Acme" workspace');
  expect(prompt).toContain("What it should do: Summarize my issues.");
  expect(prompt).toContain(base.endpoint);
});

it("has the agent ask when nothing is described", () => {
  const prompt = newAppPrompt({ ...base, endpoint: null, description: " " });
  expect(prompt).toContain("Ask me what the app should do.");
  expect(prompt).not.toContain("null");
});
