import type { FidePluginEntry, FidePluginHookSummary } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { describeHook, hooksReview } from "./pluginHooks";

const hook = (overrides: Partial<FidePluginHookSummary> = {}): FidePluginHookSummary => ({
  event: "thread.settled",
  server: "linear",
  tool: "save_comment",
  payloadFields: ["issues.linear.0.key", "reply.text"],
  ...overrides,
});

describe("describeHook", () => {
  it("names when it fires, what it calls, where, and the fields it sends", () => {
    expect(describeHook(hook())).toEqual({
      when: "A thread settles",
      tool: "save_comment",
      server: "linear",
      fields: ["issues.linear.0.key", "reply.text"],
    });
  });

  it("states a turn hook's statuses and subagent setting, and the whole event", () => {
    expect(
      describeHook(
        hook({
          event: "turn.completed",
          statuses: ["completed", "failed"],
          includeSubagents: true,
          payloadFields: ["event"],
        }),
      ),
    ).toMatchObject({
      when: "A turn ends (status completed or failed, subagent threads too)",
      fields: ["the whole event"],
    });
  });
});

describe("hooksReview", () => {
  const entry = (fields: Partial<FidePluginEntry>) => fields as FidePluginEntry;

  it("has nothing to review without hooks", () => {
    expect(hooksReview(entry({}))).toEqual({ kind: "none" });
  });

  it("asks for approval of new hooks, and again when approved ones changed", () => {
    expect(hooksReview(entry({ hooksFingerprint: "sha256:a", hooksPendingReview: true }))).toEqual({
      kind: "pending",
      changed: false,
      fingerprint: "sha256:a",
    });
    expect(
      hooksReview(
        entry({
          hooksFingerprint: "sha256:b",
          approvedHooksFingerprint: "sha256:a",
          hooksPendingReview: true,
        }),
      ),
    ).toEqual({ kind: "pending", changed: true, fingerprint: "sha256:b" });
  });

  it("treats matching fingerprints as approved", () => {
    expect(
      hooksReview(
        entry({
          hooksFingerprint: "sha256:a",
          approvedHooksFingerprint: "sha256:a",
          hooksPendingReview: false,
        }),
      ),
    ).toEqual({ kind: "approved" });
  });
});
