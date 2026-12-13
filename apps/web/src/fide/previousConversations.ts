import type {
  AgentSessionScanResult,
  AgentSessionSource,
  FideT3ImportScanResult,
} from "@t3tools/contracts";

import { matchesImportFolder } from "./importActions";

// Raw session import copies only transcripts active within this window
// (`RECENT_THREAD_WINDOW_MS` in the server's AgentSessionScanner), so older history is not offered.
const AGENT_HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface PreviousConversations {
  /** Threads the T3 Code importer would copy for this folder. */
  readonly t3Threads: number;
  /** Raw agent sources with recent, not yet imported transcripts for this folder. */
  readonly agentSources: ReadonlyArray<AgentSessionSource>;
}

// Folder-add offers read only the default ~/.t3 home; custom T3 homes are chosen explicitly in Settings.
// Folder scans omit both options. Include separate copies in the offer and count
// deleted threads only for the chooser where the user can explicitly restore them.
export function t3ThreadsForFolder(
  scan: FideT3ImportScanResult,
  workspaceRoot: string,
  options: { readonly withOptIn?: boolean } = {},
): number {
  if (scan === null) return 0;
  return scan.projects
    .filter((project) => matchesImportFolder(project.workspaceRoot, workspaceRoot))
    .reduce(
      (sum, project) =>
        sum +
        project.eligible +
        project.continued -
        (project.missingFolder?.threads.filter((t) => t.status === "continued").length ?? 0) +
        (options.withOptIn
          ? project.deleted +
            (project.missingFolder?.threads.filter((t) => t.status !== "deleted").length ?? 0)
          : 0),
      0,
    );
}

export function agentSourcesForFolder(
  scan: AgentSessionScanResult,
  workspaceRoot: string,
  now: number,
): ReadonlyArray<AgentSessionSource> {
  const cutoff = now - AGENT_HISTORY_WINDOW_MS;
  const sources = new Set<AgentSessionSource>();
  for (const candidate of scan.candidates) {
    if (candidate.threadCount === 0 || candidate.lastActiveAt === null) continue;
    if (Date.parse(candidate.lastActiveAt) < cutoff) continue;
    if (!matchesImportFolder(candidate.path, workspaceRoot)) continue;
    for (const source of candidate.sources) sources.add(source);
  }
  return [...sources];
}

export function previousConversations(found: PreviousConversations): PreviousConversations | null {
  return found.t3Threads > 0 || found.agentSources.length > 0 ? found : null;
}

const SOURCE_NAMES: Record<AgentSessionSource, string> = {
  claudeAgent: "Claude",
  codex: "Codex",
  pi: "Pi",
};

function list(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function describePreviousConversations(found: PreviousConversations): string {
  const parts: string[] = [];
  if (found.t3Threads > 0) {
    parts.push(`${found.t3Threads} T3 Code ${found.t3Threads === 1 ? "thread" : "threads"}`);
  }
  if (found.agentSources.length > 0) {
    parts.push(`recent ${list(found.agentSources.map((source) => SOURCE_NAMES[source]))} history`);
  }
  return `This folder has ${list(parts)}. Review to choose what to copy.`;
}
