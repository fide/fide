import { describe, expect, it } from "vite-plus/test";

import { isFideOrT3McpServer, toFideExtensionSource, toUpstreamToolLabel } from "./agentNames.ts";

describe("isFideOrT3McpServer", () => {
  it("accepts Fide's server name and T3 Code's spellings", () => {
    for (const name of ["fide", "Fide", "t3-code", "t3_code", "t3code", "T3 Code"]) {
      expect(isFideOrT3McpServer(name), name).toBe(true);
    }
    for (const name of ["other", "fide-direct", "fide_thread_read", ""]) {
      expect(isFideOrT3McpServer(name), name).toBe(false);
    }
  });
});

describe("toUpstreamToolLabel", () => {
  it.each([
    ["mcp__fide__fide_thread_read", "mcp__t3-code__t3_thread_read"],
    ["mcp__fide-direct__fide_thread_read", "mcp__t3-code-direct__t3_thread_read"],
    ["fide__fide_thread_read", "t3-code__t3_thread_read"],
    ["fide/fide_thread_read", "t3-code/t3_thread_read"],
    ["fide.fide_thread_read", "t3-code.t3_thread_read"],
    ["@fide/fide_thread_read", "@t3-code/t3_thread_read"],
    ["fide-thread_abc_fide_thread_read", "t3-code-thread_abc_t3_thread_read"],
    ["mcp_fide_fide_thread_read", "mcp_t3-code_t3_thread_read"],
    ["fide_thread_read", "t3_thread_read"],
    ['fide_thread_read: {"threadId":"t"}', 't3_thread_read: {"threadId":"t"}'],
    ["fide_thread_read_fide", "t3_thread_read_t3-code"],
    ["fide_thread_read (fide MCP Server)", "t3_thread_read (t3-code MCP Server)"],
    ["mcp__editor_fide_f6129534__fide_thread_read", "mcp__editor_t3_code_f6129534__t3_thread_read"],
  ])("%s", (label, upstream) => {
    expect(toUpstreamToolLabel(label)).toBe(upstream);
  });

  it("leaves upstream names and other text alone", () => {
    for (const label of [
      "mcp__t3-code__t3_thread_read",
      "mcp__other__delegate_task",
      "Run git status",
      "Confide in me",
    ]) {
      expect(toUpstreamToolLabel(label), label).toBe(label);
    }
  });
});

describe("toFideExtensionSource", () => {
  it("renames the server in every place it appears", () => {
    expect(toFideExtensionSource('"mcp__t3-code__" + name; "t3-code/" + name; t3_code')).toBe(
      '"mcp__fide__" + name; "fide/" + name; t3_code',
    );
  });
});
