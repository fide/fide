import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  FideT3ImportListThreadsInput,
  FideT3ImportListThreadsResult,
  FideT3ImportRunInput,
  FideT3ImportRunResult,
  FideT3ImportScanResult,
} from "./fideT3Import.ts";

describe("T3 Code import", () => {
  it("distinguishes missing T3 data from an empty database", () => {
    const scan = Schema.decodeUnknownSync(FideT3ImportScanResult);
    expect(scan(null)).toBeNull();
    const empty = {
      projects: [],
      settings: null,
      settingsError: null,
    };
    expect(scan(empty)).toEqual(empty);
  });

  it("reports a no-op retry separately from threads the user can retry later", () => {
    const result = Schema.decodeUnknownSync(FideT3ImportRunResult);
    const project = {
      sourceProjectId: "a",
      imported: 0,
      settled: 0,
      upToDate: 0,
      unreadable: 0,
      alreadyImported: 4,
      active: 1,
      ambiguous: 0,
      unavailable: 0,
    };
    const decoded = result({
      projects: [project],
      importedProviders: 0,
      importedServers: 0,
      remainingThreads: [],
      missingAttachments: [],
      skippedSettings: [],
    });
    expect(decoded.projects).toEqual([project]);
    expect(() =>
      result({
        projects: [{ ...project, active: -1 }],
        importedProviders: 0,
        importedServers: 0,
        remainingThreads: [],
        missingAttachments: [],
        skippedSettings: [],
      }),
    ).toThrow();
  });

  it("validates project, thread, and settings selections", () => {
    const run = Schema.decodeUnknownSync(FideT3ImportRunInput);
    const project = { sourceProjectId: "a", revision: "fixture" };
    for (const projects of [[], [project, project], [{ ...project, revision: "" }]])
      expect(() => run({ projects })).toThrow();
    expect(() =>
      run({
        projects: [{ ...project, includeThreadIds: ["t1"], excludeThreadIds: ["t2"] }],
      }),
    ).toThrow();
    expect(() =>
      run({
        projects: [project],
        continuing: true,
      }),
    ).toThrow();
    expect(
      run({
        projects: [{ ...project, includeThreadIds: ["t1"] }],
        continuing: true,
      }),
    ).toEqual({
      projects: [{ ...project, includeThreadIds: ["t1"] }],
      continuing: true,
    });
    expect(run({ projects: [project], databasePath: "/other" })).toEqual({ projects: [project] });
    expect(
      run({
        projects: [],
        settings: { revision: "rev", providerIds: ["codex"], serverIds: [] },
      }),
    ).toEqual({
      projects: [],
      settings: { revision: "rev", providerIds: ["codex"], serverIds: [] },
    });
    expect(() =>
      run({
        projects: [],
        settings: { revision: "rev", providerIds: [], serverIds: [] },
      }),
    ).toThrow();
  });

  it("decodes thread list inputs and results", () => {
    const listInput = Schema.decodeUnknownSync(FideT3ImportListThreadsInput);
    const listResult = Schema.decodeUnknownSync(FideT3ImportListThreadsResult);
    expect(listInput({ sourceProjectId: "p", query: "build", offset: 0, limit: 25 })).toEqual({
      sourceProjectId: "p",
      query: "build",
      offset: 0,
      limit: 25,
    });
    expect(
      listResult({
        threads: [
          {
            sourceThreadId: "t1",
            title: "Build",
            createdAt: null,
            updatedAt: "2026-12-12T00:00:00.000Z",
            groupName: null,
            status: "new",
          },
        ],
        total: 1,
        hasMore: false,
      }).threads,
    ).toHaveLength(1);
  });
});
