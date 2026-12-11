import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  FideT3ImportRunInput,
  FideT3ImportRunResult,
  FideT3ImportScanResult,
} from "./fideT3Import.ts";

describe("T3 Code import", () => {
  it("distinguishes missing T3 data from an empty database", () => {
    const scan = Schema.decodeUnknownSync(FideT3ImportScanResult);
    expect(scan(null)).toBeNull();
    expect(scan({ projects: [] })).toEqual({
      projects: [],
    });
  });

  it("reports a no-op retry separately from threads the user can retry later", () => {
    const result = Schema.decodeUnknownSync(FideT3ImportRunResult);
    const project = {
      sourceProjectId: "a",
      imported: 0,
      settled: 0,
      unreadable: 0,
      alreadyImported: 4,
      active: 1,
      ambiguous: 0,
      unavailable: 0,
    };
    expect(result({ projects: [project] }).projects).toEqual([project]);
    expect(() => result({ projects: [{ ...project, active: -1 }] })).toThrow();
  });

  it("requires a nonempty selection of distinct source projects", () => {
    const run = Schema.decodeUnknownSync(FideT3ImportRunInput);
    const project = { sourceProjectId: "a", revision: "fixture" };
    for (const projects of [[], [project, project], [{ ...project, revision: "" }]])
      expect(() => run({ projects })).toThrow();
    expect(run({ projects: [project], databasePath: "/other" })).toEqual({ projects: [project] });
  });
});
