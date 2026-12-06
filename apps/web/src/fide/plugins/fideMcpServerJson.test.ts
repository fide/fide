import { describe, expect, it } from "vite-plus/test";
import { configOf, draftOf } from "../../components/settings/mcpServerForm.logic";
import {
  applyMcpServerJsonToDraft,
  mcpServerDraftToJson,
  parseMcpServerJson,
  STORED_SECRET_PLACEHOLDER,
} from "./fideMcpServerJson";

describe("fideMcpServerJson", () => {
  const playwright = draftOf("playwright", {
    type: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp"],
    env: [
      { name: "DEBUG", value: "1", sensitive: false },
      { name: "API_KEY", value: "", sensitive: true, valueRedacted: true },
    ],
  });

  const google = draftOf("google", {
    type: "http",
    url: "https://mcp.google.com/mcp",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
    oauth: {
      clientId: "cid-123",
      clientSecret: { value: "", sensitive: true, valueRedacted: true },
      issuer: "https://accounts.google.com",
    },
  });

  it("parses vendor JSON snippets into upstream drafts", () => {
    const parsed = parseMcpServerJson(
      JSON.stringify({
        mcpServers: {
          Linear: { url: "https://mcp.linear.app/mcp", headers: { Authorization: "Bearer x" } },
        },
      }),
    );
    expect(parsed).toMatchObject({
      name: "linear",
      kind: "http",
      url: "https://mcp.linear.app/mcp",
      variables: [{ name: "Authorization", value: "Bearer x", sensitive: true }],
    });

    const local = parseMcpServerJson('{ "type": "local", "command": ["bunx", "my-mcp", "--flag"] }');
    expect(local).toMatchObject({
      kind: "stdio",
      command: "bunx",
      args: "my-mcp\n--flag",
    });

    expect(parseMcpServerJson("not json")).toBeNull();
    expect(parseMcpServerJson('{ "theme": "dark" }')).toBeNull();
  });

  it("renders saved secrets as placeholders and round-trips without losing secrets or OAuth", () => {
    expect(JSON.parse(mcpServerDraftToJson(playwright))).toEqual({
      playwright: {
        command: "npx",
        args: ["-y", "@playwright/mcp"],
        env: { DEBUG: "1", API_KEY: STORED_SECRET_PLACEHOLDER },
      },
    });

    const roundTripped = applyMcpServerJsonToDraft(mcpServerDraftToJson(google), google);
    expect(roundTripped.ok).toBe(true);
    if (!roundTripped.ok) return;
    expect(configOf(roundTripped.draft)).toEqual(configOf(google));
  });

  it("replaces, drops, and rejects placeholder misuse cleanly", () => {
    const replaced = applyMcpServerJsonToDraft(
      JSON.stringify({
        playwright: {
          command: "npx",
          args: ["-y", "@playwright/mcp"],
          env: { API_KEY: "new-secret" },
        },
      }),
      playwright,
    );
    expect(replaced.ok).toBe(true);
    if (replaced.ok) {
      expect(configOf(replaced.draft).transport).toEqual({
        type: "stdio",
        command: "npx",
        args: ["-y", "@playwright/mcp"],
        env: [{ name: "API_KEY", value: "new-secret", sensitive: true }],
      });
    }

    const badPlaceholder = applyMcpServerJsonToDraft(
      JSON.stringify({ command: "npx", env: { DEBUG: STORED_SECRET_PLACEHOLDER } }),
      playwright,
    );
    expect(badPlaceholder).toEqual({
      ok: false,
      message: `DEBUG has no saved secret. ${STORED_SECRET_PLACEHOLDER} only keeps a secret that is already saved; enter the value instead.`,
    });

    const badJson = applyMcpServerJsonToDraft("{ nope", playwright);
    expect(badJson).toEqual({ ok: false, message: "This isn't valid JSON." });
  });
});
