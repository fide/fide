/**
 * Prompts for the "Fix with agent" and "Edit with agent" actions. They name the file or
 * server and the reported problem only; values from configs never go into a prompt, so
 * secrets stay out of threads.
 */

const INSPECT_FIRST =
  "Inspect the relevant files first and explain what you find. Ask me before deleting anything or making changes beyond what's needed.";

/** Joins lines, dropping absent ones; `""` is a deliberate paragraph break. */
const lines = (...parts: ReadonlyArray<string | null>) =>
  parts.filter((part) => part !== null).join("\n");

export function buildFixNativeConfigPrompt(input: {
  readonly providerLabel: string;
  readonly filePath: string;
  readonly message: string;
}): string {
  return lines(
    `Fide could not read the ${input.providerLabel} MCP config at \`${input.filePath}\`.`,
    `Error: ${input.message}`,
    "",
    `Find out why it can't be read and fix the file so ${input.providerLabel} and Fide can load its MCP servers again. Keep every server that is already configured.`,
    INSPECT_FIRST,
  );
}

export function buildFixMcpServerPrompt(input: {
  readonly kind: "plugin" | "standalone" | "native";
  readonly name: string;
  readonly pluginName?: string | undefined;
  readonly filePath?: string | undefined;
  readonly transportSummary?: string | undefined;
  readonly problem: string;
}): string {
  const subject =
    input.kind === "plugin"
      ? `The MCP server \`${input.name}\` from the Fide plugin \`${input.pluginName ?? input.name}\` fails to start or connect.`
      : input.kind === "native"
        ? `The MCP server \`${input.name}\`, configured in a provider config file, fails to start or connect.`
        : `The Fide MCP server \`${input.name}\` fails to start or connect.`;
  return lines(
    subject,
    input.filePath === undefined ? null : `Config file: \`${input.filePath}\``,
    input.transportSummary === undefined ? null : `Runs: \`${input.transportSummary}\``,
    `Error: ${input.problem}`,
    "",
    "Diagnose why it fails, for example a missing command, dependency, file, URL or credential, and fix it so the server connects and lists its tools. If it needs a secret or credential, tell me what to set instead of writing one yourself.",
    INSPECT_FIRST,
  );
}

export function buildEditSkillPrompt(input: {
  readonly name: string;
  readonly skillPath: string;
}): string {
  return lines(
    `I want to change the skill \`${input.name}\` at \`${input.skillPath}\`.`,
    "",
    "Read the skill and summarize what it does, then ask me what I'd like to change before editing it.",
  );
}

export function buildEditPluginFilePrompt(input: {
  readonly pluginName: string;
  readonly root: string;
  readonly filePath: string;
}): string {
  return lines(
    `I want to change \`${input.filePath}\` in the Fide plugin \`${input.pluginName}\` (plugin folder \`${input.root}\`).`,
    "",
    "Read the file and summarize what it does, then ask me what I'd like to change before editing it.",
  );
}

export function buildEditPluginViewPrompt(input: {
  readonly pluginName: string;
  readonly viewTitle: string;
  readonly root: string;
  readonly entry?: string | undefined;
  readonly localFolder: boolean;
}): string {
  return lines(
    `I want to edit the "${input.viewTitle}" view of the Fide plugin \`${input.pluginName}\` (installed at \`${input.root}\`).`,
    input.entry === undefined ? null : `Built view document: \`${input.entry}\``,
    input.localFolder
      ? "Note: This plugin is installed from a local folder, so edits modify that folder in place."
      : null,
    "Check the plugin's AGENTS.md or package.json for build instructions and rebuild the view after making changes so Fide reloads it automatically.",
    "",
    "What I'd like to change:",
  );
}

export function buildRepairConnectionDriftPrompt(input: {
  readonly pluginName: string;
  readonly root: string;
  readonly dependencyId: string;
  readonly connectionName: string;
  readonly summary: string;
  readonly issues: ReadonlyArray<string>;
}): string {
  return lines(
    `The bound MCP connection \`${input.connectionName}\` for dependency \`${input.dependencyId}\` in Fide plugin \`${input.pluginName}\` (folder \`${input.root}\`) has tool or schema drift.`,
    `Summary: ${input.summary}`,
    ...input.issues.map((issue) => `- ${issue}`),
    "",
    "Inspect the plugin manifest and view/hook code to see how to adapt to the current tool schemas without silently granting new permissions or writing secrets.",
    INSPECT_FIRST,
  );
}
