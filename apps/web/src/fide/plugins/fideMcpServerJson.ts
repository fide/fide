import {
  draftOf,
  keepsSavedValue,
  newVariableDraft,
  type McpServerDraft,
  type McpVariableDraft,
} from "../../components/settings/mcpServerForm.logic";

/** Stands in for a saved secret in the JSON view, which never shows its value. */
export const STORED_SECRET_PLACEHOLDER = "<stored secret>";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isServerEntry = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) &&
  ("command" in value || "url" in value || "serverUrl" in value || "httpUrl" in value);

/**
 * Read the JSON snippet MCP vendors publish (`{"mcpServers": {...}}`, a bare
 * `{"name": {...}}` map, or one server object) into an upstream `McpServerDraft`.
 * Values in `env` and `headers` default to sensitive, since that is where keys go.
 */
export function parseMcpServerJson(text: string): McpServerDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  let record: Record<string, unknown> = parsed;
  for (const key of ["mcpServers", "servers", "mcp"]) {
    const nested = Object.hasOwn(record, key) ? record[key] : undefined;
    if (isRecord(nested)) {
      record = nested;
      break;
    }
  }
  const [name, server] = isServerEntry(record)
    ? ["", record]
    : (Object.entries(record).find(([, value]) => isServerEntry(value)) ?? ["", undefined]);
  if (server === undefined || !isServerEntry(server)) return null;

  const toVariables = (value: unknown): ReadonlyArray<McpVariableDraft> =>
    isRecord(value)
      ? Object.entries(value).map(([key, entry]) => ({
          ...newVariableDraft(),
          name: key,
          value: typeof entry === "string" ? entry : String(entry),
          sensitive: true,
        }))
      : [];

  const url = server.url ?? server.serverUrl ?? server.httpUrl;
  if (typeof url === "string") {
    return {
      ...draftOf(name.toLowerCase()),
      kind: "http",
      url,
      variables: toVariables(server.headers),
    };
  }

  const commandValue = server.command;
  const commandParts = Array.isArray(commandValue)
    ? commandValue.filter((part): part is string => typeof part === "string")
    : typeof commandValue === "string"
      ? [commandValue]
      : [];
  const [command = "", ...commandArgs] = commandParts;
  const args = Array.isArray(server.args)
    ? server.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  const allArgs = [...commandArgs, ...args];
  return {
    ...draftOf(name.toLowerCase()),
    kind: "stdio",
    command,
    args: allArgs.join("\n"),
    ...(allArgs.length > 0 ? { savedArgs: allArgs } : {}),
    variables: toVariables(server.env ?? server.environment),
  };
}

const variablesToJson = (
  variables: ReadonlyArray<McpVariableDraft>,
): Record<string, string> | null => {
  const entries = variables
    .filter((variable) => variable.name.trim() !== "")
    .map((variable) => [
      variable.name.trim(),
      keepsSavedValue(variable) ? STORED_SECRET_PLACEHOLDER : variable.value,
    ]);
  return entries.length === 0 ? null : Object.fromEntries(entries);
};

/** The draft as an editable JSON snippet; saved secrets show as `STORED_SECRET_PLACEHOLDER`. */
export function mcpServerDraftToJson(draft: McpServerDraft): string {
  let entry: Record<string, unknown>;
  if (draft.kind === "stdio") {
    const args =
      draft.savedArgs !== undefined && draft.args === draft.savedArgs.join("\n")
        ? draft.savedArgs
        : draft.args.split("\n").filter((arg) => arg.trim().length > 0);
    const env = variablesToJson(draft.variables);
    entry = {
      command: draft.command,
      ...(args.length > 0 ? { args } : {}),
      ...(env === null ? {} : { env }),
    };
  } else {
    const headers = variablesToJson(draft.variables);
    entry = { url: draft.url, ...(headers === null ? {} : { headers }) };
  }
  const name = draft.name.trim();
  return JSON.stringify(name === "" ? entry : { [name]: entry }, null, 2);
}

export type McpServerJsonResult =
  | { readonly ok: true; readonly draft: McpServerDraft }
  | { readonly ok: false; readonly message: string };

/**
 * Read edited JSON back into an upstream `McpServerDraft`. A variable still set to
 * `STORED_SECRET_PLACEHOLDER` keeps the secret saved under that name; one left out of
 * the JSON is removed. The OAuth client registration is not part of the JSON and is kept.
 */
export function applyMcpServerJsonToDraft(
  rawJson: string,
  previousDraft: McpServerDraft,
): McpServerJsonResult {
  try {
    JSON.parse(rawJson);
  } catch {
    return { ok: false, message: "This isn't valid JSON." };
  }
  const parsed = parseMcpServerJson(rawJson);
  if (parsed === null) {
    return {
      ok: false,
      message: 'Couldn\'t find a server in that JSON. It needs a "command" or a "url".',
    };
  }
  const sameKind = parsed.kind === previousDraft.kind;
  const previousVariables = sameKind ? previousDraft.variables : [];
  const caseInsensitive = parsed.kind === "http";
  const merged: McpVariableDraft[] = [];
  for (const variable of parsed.variables) {
    const prev = previousVariables.find((candidate) =>
      caseInsensitive
        ? candidate.name.trim().toLowerCase() === variable.name.toLowerCase()
        : candidate.name.trim() === variable.name,
    );
    if (variable.value === STORED_SECRET_PLACEHOLDER) {
      if (prev === undefined || prev.savedAs === undefined) {
        return {
          ok: false,
          message: `${variable.name} has no saved secret. ${STORED_SECRET_PLACEHOLDER} only keeps a secret that is already saved; enter the value instead.`,
        };
      }
      merged.push({
        ...prev,
        name: variable.name,
        value: "",
        sensitive: true,
        savedAs: prev.savedAs,
      });
      continue;
    }
    merged.push({
      ...(prev ?? variable),
      name: variable.name,
      value: variable.value,
      sensitive: prev?.sensitive ?? true,
      ...(prev?.savedAs !== undefined && variable.value.length === 0
        ? { savedAs: prev.savedAs }
        : {}),
    });
  }
  return {
    ok: true,
    draft: {
      ...parsed,
      name: parsed.name === "" ? previousDraft.name : parsed.name,
      variables: merged,
      oauth: previousDraft.oauth,
    },
  };
}
