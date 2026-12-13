import { ContextHandoffId, MessageId, ProviderInstanceId, RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { importBoundary, type ImportRun } from "./importBoundary";

const first = {
  id: RunId.make("first"),
  status: "completed",
  userMessageId: MessageId.make("prompt"),
  contextHandoffId: ContextHandoffId.make("import"),
  modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "opus" },
} satisfies ImportRun;

const prompt = {
  kind: "message",
  id: "prompt-row",
  message: { role: "user", id: first.userMessageId },
} as const;
const handoff = {
  kind: "event",
  id: "handoff-row",
  projectedItem: {
    item: {
      type: "handoff",
      runId: first.id,
      status: "completed",
      contextHandoffId: first.contextHandoffId,
      fromProviderThreadIds: [],
    },
  },
} as const;

it("shows the divider at the end without a model until the first Fide turn", () => {
  expect(importBoundary([], [])).toEqual({ rowId: null, model: null, replace: false });
  expect(importBoundary([{ ...first, status: "rolled_back" }], [])?.rowId).toBeNull();
});

it("anchors to the first prompt and keeps the original model across later switches", () => {
  const second = {
    ...first,
    id: RunId.make("second"),
    userMessageId: MessageId.make("other"),
    modelSelection: { ...first.modelSelection, model: "sonnet" },
  };
  const later = {
    ...handoff,
    projectedItem: { item: { ...handoff.projectedItem.item, runId: second.id } },
  };
  expect(importBoundary([first, second], [prompt, later])).toEqual({
    rowId: prompt.id,
    model: first.modelSelection,
    replace: false,
  });
  expect(importBoundary([first, second], [later])).toBeNull();
});

it("replaces only a successful import handoff and keeps failures visible", () => {
  expect(importBoundary([first], [handoff, prompt])).toEqual({
    rowId: handoff.id,
    model: first.modelSelection,
    replace: true,
  });
  const failed = {
    ...handoff,
    projectedItem: { item: { ...handoff.projectedItem.item, status: "failed" as const } },
  };
  expect(importBoundary([first], [failed, prompt])?.replace).toBe(false);
});
