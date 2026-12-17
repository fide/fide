import {
  DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  type FideT3ImportRunResult,
  type FideT3ImportSettingsPreview,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  ALL_THREADS,
  resumeInput,
  buildRunInput,
  canChooseCustomT3Home,
  DEFAULT_T3_IMPORT_THREAD_OPTIONS,
  contentCount,
  groupMissingAttachments,
  importActionLabel,
  importCounts,
  importOutcome,
  importedProviderBlock,
  remainingSelection,
  isStaleImportScanError,
  isThreadSelected,
  mergeImportRunResult,
  NO_SETTINGS_EXCLUSIONS,
  NO_THREADS,
  optInCounts,
  projectSelectionInput,
  projectStatusBadges,
  remainingThreadCount,
  reconcileSelections,
  reviewedProjects,
  searchImportProjects,
  selectedThreadCount,
  setAllProjects,
  setAllSettings,
  settingsCheckState,
  settingsResultLines,
  settingsSelection,
  settingsSummary,
  shouldShowOtherMachineT3Hint,
  skippedSummary,
  threadSelectionState,
  toggleExcluded,
  toggleThread,
  threadFilterInput,
  onlyMatchingThreads,
  withProjectSelection,
  type ProjectSelections,
} from "./t3ImportState";

const id = ProjectId.make("grouped");
const project = {
  sourceProjectId: id,
  title: "Example",
  revision: "r",
  workspaceRoot: "/example",
  groups: [{ id: "group", name: "Group" }],
  eligible: 5,
  updated: 1,
  restorable: 1,
  deleted: 2,
  continued: 1,
  unavailable: 0,
  worktrees: 0,
  missingPaths: [],
  active: 1,
  ambiguous: 0,
  alreadyImported: 4,
};
const plain = {
  ...project,
  sourceProjectId: ProjectId.make("plain"),
  revision: "p",
  groups: [],
  eligible: 3,
  updated: 0,
  restorable: 0,
};
const t1 = ThreadId.make("t1");
const t2 = ThreadId.make("t2");
const t3 = ThreadId.make("t3");
const content = DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS;
const defaults = DEFAULT_T3_IMPORT_THREAD_OPTIONS;
const picked = (...ids: ThreadId[]) => new Map(ids.map((tid) => [tid, "new" as const]));
const settingsCounts = { importedProviders: 0, importedServers: 0 };

const settings: FideT3ImportSettingsPreview = {
  revision: "s",
  providers: [
    { id: "codex", label: "Codex", driver: "codex" },
    { id: "claude", label: "Claude", driver: "claudeAgent" },
  ],
  servers: [{ id: "docs", label: "Docs" }],
  skipped: [{ id: "vault", label: "Vault", kind: "mcp", reason: "Uses an external vault" }],
};

describe("isStaleImportScanError", () => {
  it("recognizes stale scan revision errors that should trigger an in-place rescan", () => {
    expect(
      isStaleImportScanError("The selected T3 projects changed. Rescan and select projects again."),
    ).toBe(true);
    expect(isStaleImportScanError("T3 Code settings changed. Rescan and review them again.")).toBe(
      true,
    );
    expect(isStaleImportScanError("The Fide thread changed. Rescan before importing.")).toBe(true);
    expect(
      isStaleImportScanError(
        "Missing folders or thread selections changed. Review the import again.",
      ),
    ).toBe(true);
    expect(isStaleImportScanError("Thread deleted. Review the import again.")).toBe(true);
  });

  it("ignores unavailable-source and unrelated errors", () => {
    expect(
      isStaleImportScanError("T3 Code data is no longer available. Rescan and try again."),
    ).toBe(false);
    expect(isStaleImportScanError("Couldn’t save an attachment in Fide.")).toBe(false);
    expect(isStaleImportScanError(null)).toBe(false);
  });
});

describe("thread selection", () => {
  it("counts exactly in both modes before every page is loaded", () => {
    expect(selectedThreadCount(ALL_THREADS, 553)).toBe(553);
    expect(selectedThreadCount({ mode: "all", excluded: picked(t1, t2) }, 553)).toBe(551);
    expect(selectedThreadCount({ mode: "none", included: picked(t1) }, 553)).toBe(1);
    expect(selectedThreadCount(NO_THREADS, 553)).toBe(0);
  });

  it("reports checked, unchecked and indeterminate project states", () => {
    expect(threadSelectionState(ALL_THREADS, 3)).toBe("checked");
    expect(threadSelectionState(NO_THREADS, 3)).toBe("unchecked");
    expect(threadSelectionState({ mode: "all", excluded: picked(t1) }, 3)).toBe("indeterminate");
    expect(threadSelectionState({ mode: "none", included: picked(t1) }, 3)).toBe("indeterminate");
  });

  it("toggles threads and normalizes when every thread is in or out", () => {
    const thread = (sourceThreadId: ThreadId) => ({ sourceThreadId, status: "new" as const });
    const one = toggleThread(ALL_THREADS, thread(t1), false, 2);
    expect(one).toEqual({ mode: "all", excluded: picked(t1) });
    expect(isThreadSelected(one, t1)).toBe(false);
    expect(isThreadSelected(one, t2)).toBe(true);
    expect(toggleThread(one, thread(t2), false, 2)).toBe(NO_THREADS);
    expect(toggleThread(one, thread(t1), true, 2)).toEqual(ALL_THREADS);

    const some = toggleThread(NO_THREADS, thread(t1), true, 2);
    expect(some).toEqual({ mode: "none", included: picked(t1) });
    expect(toggleThread(some, thread(t2), true, 2)).toBe(ALL_THREADS);
    expect(toggleThread(some, thread(t1), false, 2)).toEqual(NO_THREADS);
  });

  it("maps to either includeThreadIds or excludeThreadIds, never both", () => {
    expect(projectSelectionInput(project, ALL_THREADS)).toEqual({
      sourceProjectId: id,
      revision: "r",
    });
    expect(projectSelectionInput(project, { mode: "all", excluded: picked(t1) })).toEqual({
      sourceProjectId: id,
      revision: "r",
      excludeThreadIds: [t1],
    });
    expect(projectSelectionInput(project, { mode: "none", included: picked(t2, t3) })).toEqual({
      sourceProjectId: id,
      revision: "r",
      includeThreadIds: [t2, t3],
    });
    expect(projectSelectionInput(project, NO_THREADS)).toBeNull();
  });

  it("selects every eligible project by default and supports select all and clear", () => {
    expect(buildRunInput({ projects: [project, plain], selections: new Map(), content })).toEqual({
      count: 8,
      input: {
        projects: [
          { sourceProjectId: id, revision: "r" },
          { sourceProjectId: plain.sourceProjectId, revision: "p" },
        ],
        content,
        copyContinued: true,
      },
    });
    const cleared = setAllProjects([project, plain], false);
    expect(buildRunInput({ projects: [project, plain], selections: cleared, content })).toEqual({
      count: 0,
      input: null,
    });
    const partial = withProjectSelection(cleared, id, { mode: "none", included: picked(t1) });
    expect(
      buildRunInput({ projects: [project, plain], selections: partial, content, t3Home: "/t3" }),
    ).toEqual({
      count: 1,
      input: {
        t3Home: "/t3",
        projects: [{ sourceProjectId: id, revision: "r", includeThreadIds: [t1] }],
        content,
        copyContinued: true,
      },
    });
  });

  it("drops projects with nothing eligible even when stale selections name them", () => {
    const stale = { ...project, eligible: 0 };
    expect(
      buildRunInput({ projects: [stale], selections: setAllProjects([stale], true), content }),
    ).toEqual({ count: 0, input: null });
  });

  it("drops picks an option made ineligible and keeps the rest", () => {
    const mixed = new Map([
      [t1, "deleted" as const],
      [t2, "continued" as const],
      [t3, "new" as const],
    ]);
    const plainId = plain.sourceProjectId;
    const selections: ProjectSelections = new Map([
      [id, { mode: "none", included: mixed }],
      [plainId, { mode: "all", excluded: mixed }],
    ]);
    const all = { includeDeleted: true, copyContinued: true };
    expect(reconcileSelections(selections, all, false)).toEqual(selections);
    expect(reconcileSelections(selections, { ...all, includeDeleted: false }, false)).toEqual(
      new Map([
        [id, { mode: "none", included: new Map([...mixed].slice(1)) }],
        [plainId, { mode: "all", excluded: new Map([...mixed].slice(1)) }],
      ]),
    );
    const onlyOptIn: ProjectSelections = new Map([
      [id, { mode: "none", included: new Map([[t1, "deleted" as const]]) }],
      [plainId, { mode: "all", excluded: new Map([[t1, "deleted" as const]]) }],
    ]);
    expect(reconcileSelections(onlyOptIn, defaults, false)).toEqual(
      new Map([
        [id, NO_THREADS],
        [plainId, ALL_THREADS],
      ]),
    );
  });

  it("clears a project with updated picks when content changes", () => {
    const updated = new Map([[t1, "updated" as const]]);
    const selections: ProjectSelections = new Map([
      [id, { mode: "all", excluded: updated }],
      [plain.sourceProjectId, { mode: "none", included: picked(t2) }],
    ]);
    expect(reconcileSelections(selections, defaults, false)).toEqual(selections);
    expect(reconcileSelections(selections, defaults, true)).toEqual(
      new Map([
        [id, NO_THREADS],
        [plain.sourceProjectId, { mode: "none", included: picked(t2) }],
      ]),
    );
  });

  it("sends opt-in options with history and on every continuation", () => {
    const options = { includeDeleted: true, copyContinued: false };
    const { input } = buildRunInput({
      projects: [project],
      selections: new Map(),
      content,
      threadOptions: options,
    });
    expect(input).toEqual({
      projects: [{ sourceProjectId: id, revision: "r" }],
      includeDeleted: true,
      content,
    });
    expect(resumeInput(input!, [{ sourceProjectId: id, threadIds: [t1] }])).toEqual({
      projects: [{ sourceProjectId: id, revision: "r", includeThreadIds: [t1] }],
      includeDeleted: true,
      content,
      continuing: true,
    });
  });

  it("totals opt-in counts across projects", () => {
    expect(optInCounts([project, { ...plain, deleted: 1, continued: 0 }])).toEqual({
      deleted: 3,
      continued: 1,
    });
  });
});

describe("content and settings choices", () => {
  it("shows lower bounds only for nonzero partial counts", () => {
    const totals = {
      partial: true,
      messages: 1000,
      attachments: 0,
      plans: 2,
      toolHistory: 0,
      fileChanges: 0,
    };
    expect(contentCount(totals, "plans")).toBe("2+");
    expect(contentCount(totals, "attachments")).toBeNull();
    expect(contentCount({ ...totals, partial: false }, "attachments")).toBe("0");
  });
  it("sends content toggles", () => {
    const off = { ...content, fileChanges: false };
    expect(buildRunInput({ projects: [plain], selections: new Map(), content: off }).input).toEqual(
      {
        projects: [{ sourceProjectId: plain.sourceProjectId, revision: "p" }],
        content: off,
        copyContinued: true,
      },
    );
  });

  it("selects individual providers and MCP servers", () => {
    expect(settingsSelection(settings, NO_SETTINGS_EXCLUSIONS)).toEqual({
      revision: "s",
      providerIds: ["codex", "claude"],
      serverIds: ["docs"],
    });
    const noClaude = {
      ...NO_SETTINGS_EXCLUSIONS,
      providers: toggleExcluded(new Set(), "claude", false),
    };
    expect(settingsSelection(settings, noClaude)).toEqual({
      revision: "s",
      providerIds: ["codex"],
      serverIds: ["docs"],
    });
    expect(settingsCheckState(settings, noClaude)).toBe("indeterminate");
    expect(settingsCheckState(settings, NO_SETTINGS_EXCLUSIONS)).toBe("checked");
    const none = setAllSettings(settings, false);
    expect(settingsCheckState(settings, none)).toBe("unchecked");
    expect(settingsSelection(settings, none)).toBeUndefined();
    expect(settingsSelection(null, NO_SETTINGS_EXCLUSIONS)).toBeUndefined();
    expect(toggleExcluded(none.providers, "codex", true)).toEqual(new Set(["claude"]));
  });

  it("summarizes settings including existing and skipped entries", () => {
    expect(settingsSummary(settings)).toBe("2 providers · 1 MCP server · 1 needs setup");
  });

  it("imports settings without threads and leaves unchecked settings out", () => {
    const chosen = settingsSelection(settings, NO_SETTINGS_EXCLUSIONS);
    expect(
      buildRunInput({ projects: [], selections: new Map(), content, settings: chosen }).input,
    ).toEqual({ projects: [], settings: chosen });
    expect(buildRunInput({ projects: [], selections: new Map(), content }).input).toBeNull();
  });
});

describe("batched runs", () => {
  const chosen = settingsSelection(settings, NO_SETTINGS_EXCLUSIONS);
  const input = buildRunInput({
    projects: [project],
    selections: new Map(),
    content,
    settings: chosen,
  }).input!;

  it("resumes at the next unprocessed thread across project boundaries", () => {
    const second = ProjectId.make("second");
    expect(
      remainingSelection(
        [
          { sourceProjectId: id, threadIds: [t1] },
          { sourceProjectId: second, threadIds: [t2, t3] },
        ],
        2,
      ),
    ).toEqual([{ sourceProjectId: second, threadIds: [t3] }]);
  });
  it("sends settings on the first submission only", () => {
    expect(resumeInput(input, null)).toEqual({
      projects: [{ sourceProjectId: id, revision: "r" }],
      content,
      copyContinued: true,
      settings: chosen,
    });
    expect(resumeInput(input, [{ sourceProjectId: id, threadIds: [t1, t2] }])).toEqual({
      projects: [{ sourceProjectId: id, revision: "r", includeThreadIds: [t1, t2] }],
      content,
      copyContinued: true,
      continuing: true,
    });
    expect(
      remainingThreadCount({ remainingThreads: [{ sourceProjectId: id, threadIds: [t1, t2] }] }),
    ).toBe(2);
  });

  it("reports providers and MCP servers separately", () => {
    expect(settingsResultLines(settingsCounts)).toEqual([]);
    expect(settingsResultLines({ importedProviders: 0, importedServers: 2 })).toEqual([
      "2 MCP servers imported",
    ]);
    expect(settingsResultLines({ importedProviders: 1, importedServers: 0 })).toEqual([
      "1 provider imported",
    ]);
  });

  it("labels the primary action", () => {
    expect(importActionLabel(1, false)).toBe("Import 1 thread");
    expect(importActionLabel(553, true)).toBe("Import 553 threads and settings");
    expect(importActionLabel(0, true)).toBe("Import settings");
  });

  it("merges batches without double-counting already-imported threads", () => {
    const counts = {
      sourceProjectId: id,
      active: 1,
      ambiguous: 0,
      unavailable: 0,
    };
    const first: FideT3ImportRunResult = {
      projects: [
        { ...counts, imported: 20, settled: 12, upToDate: 2, unreadable: 1, alreadyImported: 6 },
      ],
      remainingThreads: [{ sourceProjectId: id, threadIds: [t3] }],
      missingAttachments: [{ threadTitle: "Plan", fileName: "a.png" }],
      skippedSettings: [settings.skipped[0]!],
      importedProviders: 2,
      importedServers: 0,
    };
    const second: FideT3ImportRunResult = {
      projects: [
        { ...counts, imported: 5, settled: 3, upToDate: 1, unreadable: 1, alreadyImported: 26 },
      ],
      remainingThreads: [],
      missingAttachments: [{ threadTitle: "Plan", fileName: "a.png" }],
      skippedSettings: [],
      ...settingsCounts,
    };
    expect(mergeImportRunResult(mergeImportRunResult(null, first), second)).toEqual({
      projects: [
        { ...counts, imported: 25, settled: 15, upToDate: 3, unreadable: 2, alreadyImported: 6 },
      ],
      remainingThreads: [],
      missingAttachments: [
        { threadTitle: "Plan", fileName: "a.png" },
        { threadTitle: "Plan", fileName: "a.png" },
      ],
      skippedSettings: [settings.skipped[0]],
      importedProviders: 2,
      importedServers: 0,
    });
    expect(groupMissingAttachments(mergeImportRunResult(first, second).missingAttachments)).toEqual(
      [{ text: "Plan: a.png", count: 2 }],
    );
  });
});

describe("summaries", () => {
  it("closes for a clean selection even when other source threads were skipped", () => {
    const run: FideT3ImportRunResult = {
      ...settingsCounts,
      projects: [
        {
          sourceProjectId: id,
          imported: 2,
          upToDate: 1,
          unreadable: 0,
          settled: 1,
          active: 4,
          ambiguous: 3,
          unavailable: 5,
          alreadyImported: 10,
        },
      ],
      remainingThreads: [],
      missingAttachments: [],
      skippedSettings: [],
    };
    expect(importOutcome(run, 3)).toMatchObject({
      needsReview: false,
      lines: ["2 threads imported", "1 thread already up to date"],
    });
    expect(importOutcome({ ...run, projects: [], importedServers: 1 }, 0)).toMatchObject({
      needsReview: false,
      lines: ["1 MCP server imported"],
    });
    expect(importOutcome(run, 4)).toMatchObject({ needsReview: true, skipped: 1 });
    expect(
      importOutcome({ ...run, remainingThreads: [{ sourceProjectId: id, threadIds: [t1] }] }, 4),
    ).toMatchObject({ needsReview: true, remaining: 1, skipped: 0 });
    expect(
      importOutcome({ ...run, projects: [{ ...run.projects[0]!, unreadable: 1 }] }, 4),
    ).toMatchObject({ needsReview: true, unreadable: 1, skipped: 0 });
    expect(
      importOutcome(
        { ...run, missingAttachments: [{ threadTitle: "Example", fileName: "example.png" }] },
        3,
      ).needsReview,
    ).toBe(true);
    expect(importOutcome({ ...run, skippedSettings: settings.skipped }, 3).needsReview).toBe(true);
  });

  it("separates skipped counts", () => {
    const counts = importCounts([project, plain]);
    expect(counts).toEqual({
      active: 2,
      unavailable: 0,
      ambiguous: 0,
      alreadyImported: 8,
      imported: 0,
      settled: 0,
      unreadable: 0,
      upToDate: 0,
    });
    expect(skippedSummary({ ...counts, unavailable: 3, ambiguous: 1 })).toBe(
      "8 up to date · 2 busy · 3 unavailable · 1 overlap",
    );
    expect(skippedSummary(importCounts([]))).toBe("");
  });

  it("badges only the statuses a project has", () => {
    expect(projectStatusBadges({ ...project, continued: 0 }, defaults)).toEqual([
      "New",
      "Check updates",
      "Check history",
    ]);
    expect(
      projectStatusBadges(
        { ...project, eligible: 1, updated: 0, restorable: 1, continued: 0 },
        defaults,
      ),
    ).toEqual(["Check history"]);
  });

  it("badges opted-in deleted and continued threads without counting them as new", () => {
    const optedIn = { ...project, eligible: 5, updated: 1, restorable: 1 };
    expect(projectStatusBadges(optedIn, { includeDeleted: true, copyContinued: true })).toEqual([
      "Check updates",
      "Check history",
      "Deleted in Fide",
      "Continued in Fide",
    ]);
    expect(
      projectStatusBadges(
        { ...optedIn, eligible: 4 },
        { includeDeleted: true, copyContinued: false },
      ),
    ).toEqual(["Check updates", "Check history", "Deleted in Fide"]);
  });
});

it("requires an explicit choice before sending imported history to a different provider", () => {
  expect(importedProviderBlock("v1_import", "custom", "default", null)).toContain("custom");
  expect(importedProviderBlock("v1_import", "custom", "default", "default")).toBeNull();
  expect(importedProviderBlock("v1_import", "custom", "custom", null)).toBeNull();
  expect(importedProviderBlock(undefined, "custom", "default", null)).toBeNull();
});

it("hides prior counts and selections until a retry succeeds", () => {
  const ready = {
    data: {
      projects: [project],
      settings: null,
      settingsError: null,
    },
    isSuccess: true,
    isPending: false,
  };
  expect(reviewedProjects(ready, null)).toEqual([project]);
  expect(reviewedProjects(ready, "failed")).toEqual([]);
  expect(reviewedProjects({ ...ready, isPending: true }, null)).toEqual([]);
  expect(reviewedProjects({ ...ready, isSuccess: false }, null)).toEqual([]);
});

it("gates custom-folder access", () => {
  expect(canChooseCustomT3Home(true, true)).toBe(true);
  expect(canChooseCustomT3Home(true, false)).toBe(false);
  expect(canChooseCustomT3Home(false, true)).toBe(false);
  expect(canChooseCustomT3Home(undefined, true)).toBe(false);
});

it("shows the other-machine hint only after a successful negative availability result", () => {
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: true, data: false, error: null }),
  ).toBe(true);
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: true, data: true, error: null }),
  ).toBe(false);
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: false, data: null, error: null }),
  ).toBe(false);
  expect(
    shouldShowOtherMachineT3Hint({ checked: true, isSuccess: false, data: false, error: "boom" }),
  ).toBe(false);
  expect(
    shouldShowOtherMachineT3Hint({ checked: false, isSuccess: true, data: false, error: null }),
  ).toBe(false);
});

it("keeps missing folders out of Select all and freezes only the chosen recovery threads", () => {
  const thread = (sourceThreadId: ThreadId) => ({
    sourceThreadId,
    title: "Thread",
    status: "new" as const,
    groupName: null,
    createdAt: null,
    updatedAt: null,
  });
  const target = ProjectId.make("destination");
  const mixed = {
    ...project,
    eligible: 1,
    unavailable: 2,
    missingFolder: { threads: [thread(t2), thread(t3)], previousProjectId: target },
  } as const;
  const base = { projects: [mixed], selections: setAllProjects([mixed], true), content };
  expect(buildRunInput(base).count).toBe(1);
  expect(buildRunInput(base).input?.projects[0]?.recovery).toBeUndefined();
  const picks = (projectId: ProjectId | null) =>
    new Map([[id, { projectId, selected: new Set([t2]) }]]);
  expect(buildRunInput({ ...base, recoveries: picks(null) }).input).toBeNull();
  const { input, count } = buildRunInput({ ...base, recoveries: picks(target) });
  expect(count).toBe(2);
  const recovery = { projectId: target, threadIds: [t2] };
  expect(input?.projects[0]?.recovery).toEqual(recovery);
  expect(
    resumeInput(input!, [{ sourceProjectId: id, threadIds: [t2] }]).projects[0]?.recovery,
  ).toEqual(recovery);
  expect(
    resumeInput(input!, [{ sourceProjectId: id, threadIds: [t1] }]).projects[0]?.recovery,
  ).toBeUndefined();
  const only = buildRunInput({
    ...base,
    selections: setAllProjects([mixed], false),
    recoveries: picks(target),
  });
  expect(only.count).toBe(1);
  expect(only.input?.projects[0]).toMatchObject({ includeThreadIds: [t2], recovery });
});

it("uses local calendar boundaries for inclusive dates, even on clock change days", () => {
  expect(
    threadFilterInput({
      query: "  Setup ",
      field: "createdAt",
      from: "2026-03-08",
      through: "2026-03-08",
    }),
  ).toEqual({
    query: "Setup",
    date: {
      field: "createdAt",
      from: new Date(2026, 2, 8).getTime(),
      before: new Date(2026, 2, 9).getTime(),
    },
  });
});
it("replaces only the filtered project's selection and includes matches on unloaded pages", () => {
  const selection = onlyMatchingThreads({
    total: 2,
    hasMore: true,
    threads: [
      {
        sourceThreadId: t1,
        title: "Build",
        groupName: null,
        createdAt: null,
        updatedAt: null,
        status: "new",
      },
    ],
    remainingMatches: [{ sourceThreadId: t3, status: "continued" }],
  });
  const selections = withProjectSelection(setAllProjects([project, plain], true), id, selection);
  expect(
    buildRunInput({ projects: [project, plain], selections, content }).input?.projects,
  ).toEqual([
    { sourceProjectId: id, revision: project.revision, includeThreadIds: [t1, t3] },
    { sourceProjectId: plain.sourceProjectId, revision: plain.revision },
  ]);
});

it("selects complete project matches and individual matching threads only within scope", () => {
  const other = { ...plain, title: "Documentation", workspaceRoot: "/docs" };
  const entry = {
    sourceProjectId: id,
    sourceThreadId: t1,
    title: "Fix docs",
    groupName: "Release",
    status: "new",
  } as const;
  const index = [
    entry,
    { ...entry, sourceThreadId: t2, title: "Unrelated", groupName: null },
    { ...entry, sourceProjectId: ProjectId.make("outside"), sourceThreadId: t3 },
  ];
  const result = searchImportProjects([project, other], index, " DOCS ");
  expect(result.visible).toEqual([other]);
  expect(result.threads.map((t) => t.sourceThreadId)).toEqual([t1]);
  expect(result.selections.get(id)).toEqual({ mode: "none", included: picked(t1) });
  expect(result.selections.get(other.sourceProjectId)).toEqual(ALL_THREADS);
  expect(searchImportProjects([project], index, "release").threads).toHaveLength(1);
  expect(searchImportProjects([project], index, "T2").threads[0]?.sourceThreadId).toBe(t2);
});
