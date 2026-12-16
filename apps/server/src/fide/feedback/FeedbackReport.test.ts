import { expect, it } from "@effect/vitest";

import { resolveT3ToolName } from "../../feedback/FeedbackReport.ts";

it("resolves Fide-named tools to the upstream name that reports are stored under", () => {
  const tools = ["fide_feedback", "t3_feedback", "fide_thread_read", "t3_thread_read"];
  for (const name of [
    "mcp__fide__fide_thread_read",
    "mcp__fide-direct__fide_thread_read",
    "fide.fide_thread_read",
    "fide_thread_read",
    "fide-thread_1_fide_thread_read",
  ]) {
    expect(resolveT3ToolName(name, tools), name).toBe("t3_thread_read");
  }
  expect(resolveT3ToolName("mcp__fide__fide_feedback", tools)).toBe("t3_feedback");
  expect(resolveT3ToolName("fide-thread_1_fide_feedback", tools)).toBe("t3_feedback");
  expect(resolveT3ToolName("mcp__fide__fide_unknown", tools)).toBeUndefined();
});
