import { type AgentSessionProjectCandidate, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentSourcesForFolder,
  describePreviousConversations,
  previousConversations,
  t3ThreadsForFolder,
} from "./previousConversations";

const now = Date.parse("2026-12-11T12:00:00.000Z");
const t3Project = {
  sourceProjectId: ProjectId.make("source"),
  title: "Example",
  revision: "r",
  workspaceRoot: "/work/example",
  groups: [],
  eligible: 3,
  unavailable: 0,
  worktrees: 0,
  missingPaths: [],
  active: 0,
  ambiguous: 0,
  alreadyImported: 0,
  updated: 0,
  restorable: 0,
  deleted: 0,
  continued: 0,
};
const empty = { settings: null, settingsError: null } as const;
const candidate: AgentSessionProjectCandidate = {
  path: "/work/example",
  title: "example",
  sources: ["claudeAgent", "codex"],
  threadCount: 2,
  lastActiveAt: "2026-12-10T12:00:00.000Z",
  alreadyImported: false,
};
const agentScan = (candidates: ReadonlyArray<AgentSessionProjectCandidate>) => ({
  candidates,
  scannedAt: "2026-12-11T12:00:00.000Z",
});

describe("previous threads for an added folder", () => {
  it("counts only eligible T3 Code threads in the same folder", () => {
    const scan = {
      ...empty,
      projects: [
        t3Project,
        { ...t3Project, sourceProjectId: ProjectId.make("same"), workspaceRoot: "/work/example/" },
        {
          ...t3Project,
          sourceProjectId: ProjectId.make("child"),
          workspaceRoot: "/work/example/app",
        },
        { ...t3Project, sourceProjectId: ProjectId.make("done"), eligible: 0, alreadyImported: 5 },
      ],
    };
    expect(t3ThreadsForFolder(scan, "/work/example")).toBe(6);
    // The offer includes separate copies but leaves deleted threads out.
    const optInOnly = {
      ...scan,
      projects: [{ ...t3Project, eligible: 0, deleted: 2, continued: 1 }],
    };
    expect(t3ThreadsForFolder(optInOnly, "/work/example")).toBe(1);
    expect(t3ThreadsForFolder(optInOnly, "/work/example", { withOptIn: true })).toBe(3);
    expect(t3ThreadsForFolder(scan, "/work/other")).toBe(0);
    expect(t3ThreadsForFolder(null, "/work/example")).toBe(0);
    expect(t3ThreadsForFolder({ ...empty, projects: [] }, "/work/example")).toBe(0);
  });

  it("offers only recent, not yet imported agent history in the same folder", () => {
    expect(agentSourcesForFolder(agentScan([candidate]), "/work/example", now)).toEqual([
      "claudeAgent",
      "codex",
    ]);
    // An existing project's candidate carries its project ID and still matches by path.
    expect(
      agentSourcesForFolder(
        agentScan([{ ...candidate, alreadyImported: true }]),
        "/work/example/",
        now,
      ),
    ).toEqual(["claudeAgent", "codex"]);
    expect(agentSourcesForFolder(agentScan([candidate]), "/work/example/app", now)).toEqual([]);
    expect(
      agentSourcesForFolder(agentScan([{ ...candidate, threadCount: 0 }]), "/work/example", now),
    ).toEqual([]);
    expect(
      agentSourcesForFolder(
        agentScan([{ ...candidate, lastActiveAt: "2026-10-01T00:00:00.000Z" }]),
        "/work/example",
        now,
      ),
    ).toEqual([]);
  });

  it("offers nothing without matches and describes each source", () => {
    expect(previousConversations({ t3Threads: 0, agentSources: [] })).toBeNull();
    expect(describePreviousConversations({ t3Threads: 1, agentSources: [] })).toBe(
      "This folder has 1 T3 Code thread. Review to choose what to copy.",
    );
    expect(
      describePreviousConversations({ t3Threads: 0, agentSources: ["claudeAgent", "codex", "pi"] }),
    ).toBe("This folder has recent Claude, Codex and Pi history. Review to choose what to copy.");
  });
});
