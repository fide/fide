// Turns an MCP tool's `inputSchema` (JSON Schema from the server, so untrusted shape) into the
// parameter rows the tool inspector shows.

export interface McpToolParameter {
  readonly name: string;
  readonly typeLabel: string;
  readonly required: boolean;
  readonly description: string | undefined;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const typeName = (type: unknown): string | undefined => {
  if (typeof type === "string") return type;
  if (Array.isArray(type)) {
    const names = type.filter((entry): entry is string => typeof entry === "string");
    return names.length > 0 ? names.join(" | ") : undefined;
  }
  return undefined;
};

/** A short type for a parameter, as the model reads it. */
export function describeSchemaType(property: unknown): string {
  if (!isRecord(property)) return "any";
  if (Array.isArray(property.enum) && property.enum.length > 0) {
    return `one of ${property.enum.map((value) => JSON.stringify(value)).join(", ")}`;
  }
  if (property.const !== undefined) return JSON.stringify(property.const);
  const variants = Array.isArray(property.anyOf)
    ? property.anyOf
    : Array.isArray(property.oneOf)
      ? property.oneOf
      : undefined;
  const type = typeName(property.type);
  if (type === undefined && variants !== undefined && variants.length > 0) {
    return [...new Set(variants.map(describeSchemaType))].join(" | ");
  }
  if (type === "array") {
    const items = isRecord(property.items) ? describeSchemaType(property.items) : undefined;
    return items === undefined || items === "any" ? "array" : `array of ${items}`;
  }
  return type ?? "any";
}

/** Parameter rows from a tool's input schema, required ones first, then in schema order. */
export function mcpToolParameters(inputSchema: unknown): readonly McpToolParameter[] {
  if (!isRecord(inputSchema) || !isRecord(inputSchema.properties)) return [];
  const required = new Set(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const rows = Object.entries(inputSchema.properties).map(([name, property]) => {
    const fields = isRecord(property) ? property : {};
    const base = typeof fields.description === "string" ? fields.description.trim() : "";
    const defaultNote =
      fields.default === undefined ? "" : `Default: ${JSON.stringify(fields.default)}`;
    const description = [base, defaultNote].filter(Boolean).join(" · ");
    return {
      name,
      typeLabel: describeSchemaType(property),
      required: required.has(name),
      description: description || undefined,
    };
  });
  return [...rows.filter((row) => row.required), ...rows.filter((row) => !row.required)];
}

/** The raw schema as shown and copied, or `undefined` when the server sent none. */
export function formatToolSchema(inputSchema: unknown): string | undefined {
  if (inputSchema === undefined) return undefined;
  return JSON.stringify(inputSchema, null, 2);
}

/** The first line of a description, for a one-line summary. */
export function firstLine(text: string | undefined): string | undefined {
  const line = text?.trim().split("\n")[0]?.trim();
  return line || undefined;
}

/** `1.4 KB`-style size of a file. */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024)
    return `${kilobytes < 10 ? kilobytes.toFixed(1) : Math.round(kilobytes)} KB`;
  const megabytes = kilobytes / 1024;
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}

/**
 * The `SKILL.md` of a plugin skill among the plugin's files: a `SKILL.md` whose folder is named
 * after the skill. Plugin formats place skills in different folders, so only the folder name counts.
 */
export function pluginSkillFilePath(
  files: ReadonlyArray<{ readonly path: string }>,
  skillName: string,
): string | undefined {
  const wanted = skillName.toLowerCase();
  return files.find((file) => {
    const parts = file.path.split("/");
    return (
      parts.length >= 2 &&
      parts.at(-1)?.toLowerCase() === "skill.md" &&
      parts.at(-2)?.toLowerCase() === wanted
    );
  })?.path;
}

/** How the "Try tool" form edits one parameter; `json` covers arrays, objects and untyped values. */
export type ToolFormParamKind = "string" | "number" | "integer" | "boolean" | "enum" | "json";

export interface ToolFormParam {
  readonly name: string;
  readonly kind: ToolFormParamKind;
  readonly required: boolean;
  readonly description: string | undefined;
  readonly enumValues?: readonly unknown[];
}

/** A form field's value: text for most kinds, a boolean for switches, `undefined` when unset. */
export type ToolFormValue = string | boolean | undefined;
export type ToolFormValues = Readonly<Record<string, ToolFormValue>>;

const SCALAR_KINDS = new Set<string>(["string", "number", "integer", "boolean"]);

const paramKind = (property: unknown): Pick<ToolFormParam, "kind" | "enumValues"> => {
  if (!isRecord(property)) return { kind: "json" };
  if (Array.isArray(property.enum) && property.enum.length > 0) {
    return { kind: "enum", enumValues: property.enum };
  }
  // `["string", "null"]` edits as a string; any other union needs JSON.
  const types = (Array.isArray(property.type) ? property.type : [property.type]).filter(
    (type): type is string => typeof type === "string" && type !== "null",
  );
  const only = types.length === 1 ? types[0] : undefined;
  return only !== undefined && SCALAR_KINDS.has(only)
    ? { kind: only as ToolFormParamKind }
    : { kind: "json" };
};

/** The arguments a tool's schema defaults to, and how the form edits each parameter. */
export function defaultArgsFromSchema(inputSchema: unknown): {
  readonly args: Readonly<Record<string, unknown>>;
  readonly params: readonly ToolFormParam[];
} {
  if (!isRecord(inputSchema) || !isRecord(inputSchema.properties)) return { args: {}, params: [] };
  const properties = inputSchema.properties;
  const args: Record<string, unknown> = {};
  const params = mcpToolParameters(inputSchema).map((row): ToolFormParam => {
    const property = properties[row.name];
    if (isRecord(property) && property.default !== undefined) args[row.name] = property.default;
    return {
      name: row.name,
      required: row.required,
      description:
        isRecord(property) && typeof property.description === "string"
          ? property.description.trim() || undefined
          : undefined,
      ...paramKind(property),
    };
  });
  return { args, params };
}

/** Form field values for `args`; enum fields hold the JSON of their value so any type round-trips. */
export function toolFormValues(
  params: readonly ToolFormParam[],
  args: Readonly<Record<string, unknown>>,
): ToolFormValues {
  const values: Record<string, ToolFormValue> = {};
  for (const param of params) {
    const value = args[param.name];
    if (value === undefined) continue;
    switch (param.kind) {
      case "boolean":
        if (typeof value === "boolean") values[param.name] = value;
        break;
      case "string":
        values[param.name] = typeof value === "string" ? value : JSON.stringify(value);
        break;
      case "number":
      case "integer":
        values[param.name] = String(value);
        break;
      case "enum":
      case "json":
        values[param.name] = JSON.stringify(value, null, param.kind === "json" ? 2 : undefined);
        break;
    }
  }
  return values;
}

/** Typed arguments from the form, or the first field that does not parse. */
export function parseToolFormValues(
  params: readonly ToolFormParam[],
  formValues: ToolFormValues,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const value: Record<string, unknown> = {};
  for (const param of params) {
    const raw = formValues[param.name];
    if (param.kind === "boolean") {
      // A required switch left untouched shows off, so it sends false.
      if (typeof raw === "boolean") value[param.name] = raw;
      else if (param.required) value[param.name] = false;
      continue;
    }
    const text = typeof raw === "string" ? raw : "";
    const blank = param.kind === "string" ? text === "" : text.trim() === "";
    if (blank) {
      if (param.required) return { ok: false, error: `${param.name} is required.` };
      continue;
    }
    switch (param.kind) {
      case "string":
        value[param.name] = text;
        break;
      case "number":
      case "integer": {
        const number = Number(text.trim());
        if (!Number.isFinite(number)) {
          return { ok: false, error: `${param.name} must be a number.` };
        }
        if (param.kind === "integer" && !Number.isInteger(number)) {
          return { ok: false, error: `${param.name} must be a whole number.` };
        }
        value[param.name] = number;
        break;
      }
      case "enum":
      case "json":
        try {
          value[param.name] = JSON.parse(text);
        } catch {
          return { ok: false, error: `${param.name} must be valid JSON.` };
        }
        break;
    }
  }
  return { ok: true, value };
}

interface ToolCallOutput {
  readonly isError: boolean;
  readonly content: readonly unknown[];
  readonly structuredContent?: unknown;
}

const prettyJsonText = (text: string): string => {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return text;
  }
};

const contentItemText = (item: unknown): string => {
  if (!isRecord(item)) return JSON.stringify(item, null, 2);
  switch (item.type) {
    case "text":
      if (typeof item.text === "string") return prettyJsonText(item.text);
      break;
    case "image":
    case "audio":
      return `[${item.type}${typeof item.mimeType === "string" ? `: ${item.mimeType}` : ""}]`;
    case "resource": {
      const resource = isRecord(item.resource) ? item.resource : {};
      const uri = typeof resource.uri === "string" ? resource.uri : "unknown";
      return typeof resource.text === "string"
        ? `[resource: ${uri}]\n${prettyJsonText(resource.text)}`
        : `[resource: ${uri}]`;
    }
    case "resource_link":
      return `[resource link: ${typeof item.uri === "string" ? item.uri : "unknown"}]`;
  }
  return JSON.stringify(item, null, 2);
};

/** A tool result as readable text: text content unwrapped, other content summarized. */
export function formatToolCallOutputAsText(result: ToolCallOutput): string {
  if (result.content.length > 0) return result.content.map(contentItemText).join("\n\n");
  if (result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return "No output.";
}

/** A tool result exactly as the server returned it. */
export function formatToolCallOutputAsJson(result: ToolCallOutput): string {
  return JSON.stringify(
    {
      isError: result.isError,
      content: result.content,
      ...(result.structuredContent === undefined
        ? {}
        : { structuredContent: result.structuredContent }),
    },
    null,
    2,
  );
}
