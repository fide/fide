import type {
  FideConnectionDriftIssue,
  FideConnectionDriftStatus,
  FidePluginConnectionDependency,
} from "@t3tools/contracts";

export interface LiveMcpToolSpec {
  readonly name: string;
  readonly inputSchema?: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const stringArray = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const schemaMismatchDetail = (
  expectedRaw: Readonly<Record<string, unknown>>,
  actualRaw: unknown,
): string | null => {
  const actual = asRecord(actualRaw);
  if (!actual) return "Live tool did not provide a JSON object input schema.";

  const expectedProps = asRecord(expectedRaw.properties) ?? {};
  const actualProps = asRecord(actual.properties) ?? {};
  const expectedRequired = stringArray(expectedRaw.required);
  const actualRequired = stringArray(actual.required);

  for (const key of expectedRequired) {
    if (!Object.hasOwn(actualProps, key)) {
      return `Expected input property "${key}" is missing from the live tool schema.`;
    }
  }
  for (const key of actualRequired) {
    if (Object.keys(expectedProps).length > 0 && !Object.hasOwn(expectedProps, key)) {
      return `Live tool now requires unexpected input "${key}".`;
    }
  }
  for (const [key, expectedPropRaw] of Object.entries(expectedProps)) {
    const expectedProp = asRecord(expectedPropRaw);
    const actualProp = asRecord(actualProps[key]);
    if (!actualProp) {
      return `Expected input property "${key}" is missing from the live tool schema.`;
    }
    if (
      typeof expectedProp?.type === "string" &&
      typeof actualProp.type === "string" &&
      expectedProp.type !== actualProp.type
    ) {
      return `Input "${key}" changed type from "${expectedProp.type}" to "${actualProp.type}".`;
    }
  }
  return null;
};

/**
 * Compares a plugin's declared connection dependency against a live server's tool list.
 * Missing required tools or schema mismatches block the dependent integration; missing optional
 * tools degrade only those actions; newly discovered tools are never auto-granted.
 */
export function checkConnectionDrift(
  dependency: FidePluginConnectionDependency,
  liveTools: ReadonlyArray<LiveMcpToolSpec>,
): FideConnectionDriftStatus {
  const byName = new Map(liveTools.map((tool) => [tool.name, tool]));
  const issues: FideConnectionDriftIssue[] = [];

  for (const req of dependency.tools) {
    const optional = req.optional === true;
    const live = byName.get(req.name);
    if (!live) {
      issues.push({
        tool: req.name,
        optional,
        kind: "missing-tool",
        detail: optional
          ? `Optional tool "${req.name}" is not offered by the bound connection.`
          : `Required tool "${req.name}" is missing from the bound connection.`,
      });
      continue;
    }
    if (req.inputSchema) {
      const detail = schemaMismatchDetail(req.inputSchema, live.inputSchema);
      if (detail !== null) {
        issues.push({
          tool: req.name,
          optional,
          kind: "schema-mismatch",
          detail,
        });
      }
    }
  }

  if (issues.length === 0) {
    return {
      status: "ok",
      summary: `All ${dependency.tools.length} declared tools match the bound connection.`,
      issues: [],
    };
  }

  const requiredIssues = issues.filter((issue) => !issue.optional);
  if (requiredIssues.length > 0) {
    return {
      status: "blocked",
      summary: `${requiredIssues.length} required tool${requiredIssues.length === 1 ? "" : "s"} failed validation: ${requiredIssues.map((i) => i.tool).join(", ")}.`,
      issues,
    };
  }

  return {
    status: "degraded",
    summary: `${issues.length} optional tool${issues.length === 1 ? "" : "s"} unavailable: ${issues.map((i) => i.tool).join(", ")}.`,
    issues,
  };
}
