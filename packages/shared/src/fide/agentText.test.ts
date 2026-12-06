import { describe, expect, it } from "vite-plus/test";

import { FIDE_MCP_SERVER_NAME, toFideToolName, toUpstreamToolName } from "./agentNames.ts";
import { toFideAgentText } from "./agentText.ts";

describe("agent names", () => {
  it("renames only t3_ tools", () => {
    expect(FIDE_MCP_SERVER_NAME).toBe("fide");
    expect(toFideToolName("t3_thread_read")).toBe("fide_thread_read");
    expect(toFideToolName("delegate_task")).toBe("delegate_task");
    expect(toUpstreamToolName("fide_thread_read")).toBe("t3_thread_read");
    expect(toUpstreamToolName("tool_search")).toBe("tool_search");
  });
});

describe("toFideAgentText", () => {
  it("renames the server prefix and known tools", () => {
    expect(toFideAgentText("Call mcp__t3-code__t3_thread_read, then `t3_thread_send`.")).toBe(
      "Call mcp__fide__fide_thread_read, then `fide_thread_send`.",
    );
  });

  it("matches the longest tool name", () => {
    expect(toFideAgentText("t3_thread_send_attachments")).toBe("fide_thread_send_attachments");
  });

  it("renames wildcards for known tool groups", () => {
    expect(toFideAgentText("threads (t3_thread_*), projects (t3_project_*), `t3_worktree_*`")).toBe(
      "threads (fide_thread_*), projects (fide_project_*), `fide_worktree_*`",
    );
  });

  it("renames the product, the instructions tag and `t3` commands", () => {
    expect(
      toFideAgentText(
        "<t3_code_instructions>## T3 Code orchestration: T3 tools, T3 Connect, T3's. Run `t3 serve` or `t3`.</t3_code_instructions>",
      ),
    ).toBe(
      "<fide_instructions>## Fide orchestration: Fide tools, Fide, Fide's. Run `fide serve` or `fide`.</fide_instructions>",
    );
  });

  it("renames the orchestration instructions tag", () => {
    expect(
      toFideAgentText("<t3_code_orchestration_instructions>x</t3_code_orchestration_instructions>"),
    ).toBe("<fide_orchestration_instructions>x</fide_orchestration_instructions>");
  });

  it("renames the server name, including the direct server", () => {
    expect(toFideAgentText("the t3-code and t3-code-direct servers")).toBe(
      "the fide and fide-direct servers",
    );
  });

  it("keeps protocol and state names", () => {
    const text =
      "T3CODE_HOME, ~/.t3/userdata, @t3tools/shared, t3-thread://abc, t3code, `t3code`, T3 Chat, T3.workflow(), T3-Mode-Limit";
    expect(toFideAgentText(text)).toBe(text);
  });

  it("leaves unrelated text alone", () => {
    const text =
      "t3_code_runtime, t3_code_*, t3_thread_unknown, at3_thread_read, t3_thread_read_x, delegate_task";
    expect(toFideAgentText(text)).toBe(text);
  });
});
