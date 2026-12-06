import { describe, expect, it } from "vite-plus/test";

import {
  defaultArgsFromSchema,
  describeSchemaType,
  firstLine,
  formatByteSize,
  formatToolCallOutputAsJson,
  formatToolCallOutputAsText,
  formatToolSchema,
  mcpToolParameters,
  parseToolFormValues,
  pluginSkillFilePath,
  toolFormValues,
} from "./mcpToolSchema";

describe("describeSchemaType", () => {
  it("names enums, arrays, unions and constants as the model reads them", () => {
    expect(describeSchemaType({ type: "string", enum: ["a", "b"] })).toBe('one of "a", "b"');
    expect(describeSchemaType({ type: "array", items: { type: "number" } })).toBe(
      "array of number",
    );
    expect(describeSchemaType({ type: "array" })).toBe("array");
    expect(describeSchemaType({ type: ["string", "null"] })).toBe("string | null");
    expect(describeSchemaType({ anyOf: [{ type: "string" }, { type: "number" }] })).toBe(
      "string | number",
    );
    expect(describeSchemaType({ const: "fixed" })).toBe('"fixed"');
  });

  it("falls back to any for missing or malformed types", () => {
    expect(describeSchemaType({})).toBe("any");
    expect(describeSchemaType(null)).toBe("any");
    expect(describeSchemaType("string")).toBe("any");
  });
});

describe("mcpToolParameters", () => {
  it("lists required parameters first with descriptions and defaults", () => {
    expect(
      mcpToolParameters({
        type: "object",
        properties: {
          limit: { type: "integer", description: "Max results.", default: 10 },
          query: { type: "string", description: " Search text. " },
          mode: { enum: ["fast", "exact"] },
        },
        required: ["query"],
      }),
    ).toEqual([
      { name: "query", typeLabel: "string", required: true, description: "Search text." },
      {
        name: "limit",
        typeLabel: "integer",
        required: false,
        description: "Max results. · Default: 10",
      },
      {
        name: "mode",
        typeLabel: 'one of "fast", "exact"',
        required: false,
        description: undefined,
      },
    ]);
  });

  it("returns no rows for schemas without properties", () => {
    expect(mcpToolParameters(undefined)).toEqual([]);
    expect(mcpToolParameters({ type: "object" })).toEqual([]);
    expect(mcpToolParameters({ properties: [] })).toEqual([]);
  });

  it("ignores non-string required entries", () => {
    expect(
      mcpToolParameters({ properties: { a: { type: "string" } }, required: [1, "a"] }),
    ).toEqual([{ name: "a", typeLabel: "string", required: true, description: undefined }]);
  });
});

describe("formatToolSchema", () => {
  it("pretty-prints a schema and reports a missing one", () => {
    expect(formatToolSchema({ type: "object" })).toBe('{\n  "type": "object"\n}');
    expect(formatToolSchema(undefined)).toBeUndefined();
  });
});

describe("firstLine", () => {
  it("returns the first non-empty line", () => {
    expect(firstLine("  Lists files.\nMore detail.")).toBe("Lists files.");
    expect(firstLine("   ")).toBeUndefined();
    expect(firstLine(undefined)).toBeUndefined();
  });
});

describe("formatByteSize", () => {
  it("uses B, KB and MB", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1434)).toBe("1.4 KB");
    expect(formatByteSize(128 * 1024)).toBe("128 KB");
    expect(formatByteSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});

describe("pluginSkillFilePath", () => {
  const files = [
    { path: "plugin.json" },
    { path: "skills/review/SKILL.md" },
    { path: "skills/review/scripts/run.sh" },
    { path: ".claude/skills/Deploy/skill.md" },
  ];

  it("finds the SKILL.md in a folder named after the skill", () => {
    expect(pluginSkillFilePath(files, "review")).toBe("skills/review/SKILL.md");
    expect(pluginSkillFilePath(files, "deploy")).toBe(".claude/skills/Deploy/skill.md");
  });

  it("returns undefined when the skill has no file", () => {
    expect(pluginSkillFilePath(files, "missing")).toBeUndefined();
    expect(pluginSkillFilePath([{ path: "SKILL.md" }], "review")).toBeUndefined();
  });
});

describe("defaultArgsFromSchema", () => {
  it("collects defaults and the form kind of each parameter", () => {
    const { args, params } = defaultArgsFromSchema({
      type: "object",
      properties: {
        limit: { type: "integer", default: 10 },
        query: { type: "string", description: " Text. " },
        mode: { type: "string", enum: ["fast", "exact"], default: "fast" },
        verbose: { type: "boolean" },
        tags: { type: "array", items: { type: "string" } },
        note: { type: ["string", "null"] },
        either: { type: ["string", "number"] },
      },
      required: ["query"],
    });
    expect(args).toEqual({ limit: 10, mode: "fast" });
    expect(params.map((param) => [param.name, param.kind, param.required])).toEqual([
      ["query", "string", true],
      ["limit", "integer", false],
      ["mode", "enum", false],
      ["verbose", "boolean", false],
      ["tags", "json", false],
      ["note", "string", false],
      ["either", "json", false],
    ]);
    expect(params[0]?.description).toBe("Text.");
    expect(params[2]?.enumValues).toEqual(["fast", "exact"]);
  });

  it("returns nothing for schemas without properties", () => {
    expect(defaultArgsFromSchema(undefined)).toEqual({ args: {}, params: [] });
    expect(defaultArgsFromSchema({ type: "object" })).toEqual({ args: {}, params: [] });
  });
});

describe("parseToolFormValues", () => {
  const { params } = defaultArgsFromSchema({
    properties: {
      query: { type: "string" },
      limit: { type: "integer" },
      ratio: { type: "number" },
      mode: { enum: [1, "two"] },
      verbose: { type: "boolean" },
      force: { type: "boolean" },
      filter: { type: "object" },
    },
    required: ["query", "force"],
  });

  it("types each field and leaves blank optional fields out", () => {
    expect(
      parseToolFormValues(params, {
        query: "hello",
        limit: " 5 ",
        ratio: "",
        mode: "1",
        filter: '{ "a": [1] }',
      }),
    ).toEqual({
      ok: true,
      value: { query: "hello", limit: 5, mode: 1, force: false, filter: { a: [1] } },
    });
  });

  it("round-trips values through the form", () => {
    const args = {
      query: "q",
      limit: 3,
      mode: "two",
      verbose: true,
      force: false,
      filter: { b: 2 },
    };
    expect(parseToolFormValues(params, toolFormValues(params, args))).toEqual({
      ok: true,
      value: args,
    });
  });

  it("reports missing required fields and malformed values", () => {
    expect(parseToolFormValues(params, {})).toEqual({ ok: false, error: "query is required." });
    expect(parseToolFormValues(params, { query: "q", limit: "1.5" })).toEqual({
      ok: false,
      error: "limit must be a whole number.",
    });
    expect(parseToolFormValues(params, { query: "q", ratio: "abc" })).toEqual({
      ok: false,
      error: "ratio must be a number.",
    });
    expect(parseToolFormValues(params, { query: "q", filter: "{" })).toEqual({
      ok: false,
      error: "filter must be valid JSON.",
    });
  });
});

describe("formatToolCallOutputAsText", () => {
  it("unwraps text, pretty-prints JSON text, and summarizes other content", () => {
    expect(
      formatToolCallOutputAsText({
        isError: false,
        content: [
          { type: "text", text: "Done." },
          { type: "text", text: '{"a":1}' },
          { type: "image", data: "...", mimeType: "image/png" },
          { type: "resource", resource: { uri: "file:///a.txt", text: "body" } },
          { type: "resource_link", uri: "file:///b.txt", name: "b" },
        ],
      }),
    ).toBe(
      'Done.\n\n{\n  "a": 1\n}\n\n[image: image/png]\n\n[resource: file:///a.txt]\nbody\n\n[resource link: file:///b.txt]',
    );
  });

  it("falls back to structured content, then to a placeholder", () => {
    expect(
      formatToolCallOutputAsText({ isError: false, content: [], structuredContent: { ok: true } }),
    ).toBe('{\n  "ok": true\n}');
    expect(formatToolCallOutputAsText({ isError: false, content: [] })).toBe("No output.");
  });
});

describe("formatToolCallOutputAsJson", () => {
  it("shows the result without timing", () => {
    expect(
      JSON.parse(
        formatToolCallOutputAsJson({ isError: true, content: [{ type: "text", text: "x" }] }),
      ),
    ).toEqual({ isError: true, content: [{ type: "text", text: "x" }] });
  });
});
