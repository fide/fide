import { assert, it } from "@effect/vitest";
import {
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  buildHistoryTurns,
  createHeadlessRunProjector,
  formatMetadataHeader,
  type HeadlessOrchestrationEvent,
} from "./HeadlessStreamProjector.ts";

const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");
const otherRunId = RunId.make("run-0");

const baseEvent = {
  eventId: "evt-1",
  sequence: 1,
  threadId,
  occurredAt: "2026-12-03T20:00:00.000Z",
} as const;

it("emits incremental text deltas without duplication and isolates prior runs", () => {
  const projector = createHeadlessRunProjector(threadId, runId);
  const itemId = TurnItemId.make("item-1");
  const messageId = MessageId.make("msg-1");

  // Prior run item is ignored
  const ignored = projector.push({
    ...baseEvent,
    runId: otherRunId,
    type: "turn-item.updated",
    payload: {
      id: TurnItemId.make("old-item"),
      threadId,
      runId: otherRunId,
      ordinal: 1,
      status: "completed",
      createdAt: "2026-12-03T19:59:00.000Z",
      updatedAt: "2026-12-03T19:59:00.000Z",
      type: "assistant_message",
      messageId: MessageId.make("old-msg"),
      text: "old reply",
      streaming: false,
    },
  } as unknown as HeadlessOrchestrationEvent);
  assert.deepStrictEqual(ignored.events, []);

  // First snapshot
  const first = projector.push({
    ...baseEvent,
    runId,
    type: "turn-item.updated",
    payload: {
      id: itemId,
      threadId,
      runId,
      ordinal: 1,
      status: "running",
      createdAt: "2026-12-03T20:00:00.000Z",
      updatedAt: "2026-12-03T20:00:00.000Z",
      type: "assistant_message",
      messageId,
      text: "Hello",
      streaming: true,
    },
  } as unknown as HeadlessOrchestrationEvent);
  assert.deepStrictEqual(first.events, [
    { type: "text.delta", threadId, runId, itemId, delta: "Hello" },
  ]);

  // Second snapshot only emits new suffix
  const second = projector.push({
    ...baseEvent,
    runId,
    type: "turn-item.updated",
    payload: {
      id: itemId,
      threadId,
      runId,
      ordinal: 1,
      status: "completed",
      createdAt: "2026-12-03T20:00:00.000Z",
      updatedAt: "2026-12-03T20:00:01.000Z",
      type: "assistant_message",
      messageId,
      text: "Hello world!",
      streaming: false,
    },
  } as unknown as HeadlessOrchestrationEvent);
  assert.deepStrictEqual(second.events, [
    { type: "text.delta", threadId, runId, itemId, delta: " world!" },
  ]);
});

it("emits tool call updates and detects waiting and terminal states", () => {
  const projector = createHeadlessRunProjector(threadId, runId);
  const toolId = TurnItemId.make("tool-1");

  const toolRunning = projector.push({
    ...baseEvent,
    runId,
    type: "turn-item.updated",
    payload: {
      id: toolId,
      threadId,
      runId,
      ordinal: 2,
      status: "running",
      createdAt: "2026-12-03T20:00:00.000Z",
      updatedAt: "2026-12-03T20:00:00.000Z",
      type: "dynamic_tool",
      toolName: "read_itinerary",
      input: { id: "itin-1" },
    },
  } as unknown as HeadlessOrchestrationEvent);
  assert.strictEqual(toolRunning.events.length, 1);
  assert.strictEqual(toolRunning.events[0]?.type, "tool.updated");

  const waiting = projector.push({
    ...baseEvent,
    runId,
    type: "run.updated",
    payload: { id: runId, status: "waiting" },
  } as unknown as HeadlessOrchestrationEvent);
  assert.isTrue(waiting.waitingDetected);
  assert.isFalse(waiting.terminal);

  const completed = projector.push({
    ...baseEvent,
    runId,
    type: "run.updated",
    payload: { id: runId, status: "completed" },
  } as unknown as HeadlessOrchestrationEvent);
  assert.isTrue(completed.terminal);
  assert.deepStrictEqual(completed.events, [{ type: "run.completed", threadId, runId }]);
});

it("formats sanitized bounded metadata headers and ignores non-primitives", () => {
  const header = formatMetadataHeader({
    itinerary_id: "itin_123",
    note: "line1\nline2",
    nested: { ignored: true },
    count: 3,
  });
  assert.include(header, "[client-context]");
  assert.include(header, "itinerary_id=itin_123");
  assert.include(header, "note=line1 line2");
  assert.include(header, "count=3");
  assert.notInclude(header, "nested");
  assert.strictEqual(formatMetadataHeader(undefined), "");
});

it("orders history by run ordinal and returns the client's text without the metadata header", () => {
  const firstMessage = MessageId.make("msg-first");
  const secondMessage = MessageId.make("msg-second");
  const requestedAt = DateTime.makeUnsafe("2026-12-03T20:00:00.000Z");
  const turns = buildHistoryTurns({
    // A queued run can start after a newer one, so request order is not turn order.
    runs: [
      {
        id: runId,
        ordinal: 2,
        userMessageId: secondMessage,
        status: "running",
        requestedAt,
        completedAt: null,
      },
      {
        id: otherRunId,
        ordinal: 1,
        userMessageId: firstMessage,
        status: "completed",
        requestedAt: DateTime.makeUnsafe("2026-12-03T20:00:05.000Z"),
        completedAt: DateTime.makeUnsafe("2026-12-03T20:00:09.000Z"),
      },
    ],
    messages: [
      { id: firstMessage, text: `${formatMetadataHeader({ itinerary_id: "itin-1" })}Plan Sydney` },
      { id: secondMessage, text: "[client-context] is literal text here" },
    ],
    turnItems: [
      {
        id: TurnItemId.make("reply-1"),
        runId: otherRunId,
        ordinal: 1,
        status: "completed",
        type: "assistant_message",
        messageId: MessageId.make("reply-msg-1"),
        text: "Done.",
      } as unknown as OrchestrationV2TurnItem,
    ],
  });
  assert.deepStrictEqual(turns, [
    {
      runId: otherRunId,
      userMessageId: firstMessage,
      status: "completed",
      requestedAt: "2026-12-03T20:00:05.000Z",
      completedAt: "2026-12-03T20:00:09.000Z",
      userText: "Plan Sydney",
      items: [{ kind: "text", id: TurnItemId.make("reply-1"), text: "Done." }],
    },
    {
      runId,
      userMessageId: secondMessage,
      status: "running",
      requestedAt: "2026-12-03T20:00:00.000Z",
      completedAt: null,
      userText: "[client-context] is literal text here",
      items: [],
    },
  ]);
});
