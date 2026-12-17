import { isArrayNonEmpty } from "effect/Array";
import {
  OrchestrationV2TurnItemJson,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type RunId,
} from "@t3tools/contracts";
import { homeWidgetIdFromToolItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  isInlineWorkOutput,
  type ProjectionStoreV2Shape,
} from "../../orchestration-v2/ProjectionStore.ts";
import { readableSearchText } from "../../orchestration-v2/messageSearchIndex.ts";
import { IMPORTED_RUN_PREFIX } from "./T3HistoryEvents.ts";

// Match compareHistory's canonical JSON key order for activity items.
const encodeTurnItem = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export interface ImportedHistoryExtras {
  readonly runs?: readonly OrchestrationV2Run[];
  readonly forkRunIds?: readonly RunId[];
  readonly pendingForkTransfer?: OrchestrationV2ContextTransfer;
}

// Called inside the ordered sink transaction after creating a new thread. Persists the
// transcript (and optional imported runs / fork links) directly into projections and
// positions; live subscribers resync via snapshotImportedHistory on thread.created(v1_import).
export const appendTranscript = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  projection: ProjectionStoreV2Shape,
  created: OrchestrationV2StoredEvent,
  events: readonly OrchestrationV2DomainEvent[],
  extras?: ImportedHistoryExtras,
) {
  const threadId = created.event.threadId;
  if (
    created.event.type !== "thread.created" ||
    created.event.payload.historyOrigin !== "v1_import"
  )
    return yield* Effect.die("Expected new imported history");
  const stored = [created];
  yield* projection.applyStoredEvents(stored);
  if (extras?.forkRunIds) {
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET fork_run_ids_json = ${encodeJson(extras.forkRunIds)}
      WHERE thread_id = ${threadId}
    `;
  }
  if (extras?.runs?.length) {
    for (let i = 0; i < extras.runs.length; i += 128) {
      const slice = extras.runs.slice(i, i + 128);
      const runRows = slice.map((run) => ({
        run_id: run.id,
        thread_id: run.threadId,
        ordinal: run.ordinal,
        provider: run.providerInstanceId,
        provider_instance_id: run.providerInstanceId,
        provider_thread_id: run.providerThreadId,
        status: run.status,
        requested_at: DateTime.formatIso(run.requestedAt),
        completed_at: run.completedAt ? DateTime.formatIso(run.completedAt) : null,
        payload_json: encodeJson(run),
      }));
      if (isArrayNonEmpty(runRows))
        yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert(runRows)}`;
    }
  }
  if (extras?.pendingForkTransfer) {
    const transfer = extras.pendingForkTransfer;
    yield* sql`
      INSERT INTO orchestration_v2_projection_context_transfers (
        context_transfer_id,
        source_thread_id,
        target_thread_id,
        target_run_id,
        type,
        status,
        source_provider,
        source_provider_instance_id,
        target_provider,
        target_provider_instance_id,
        updated_at,
        payload_json
      )
      VALUES (
        ${transfer.id},
        ${transfer.sourceThreadId},
        ${transfer.targetThreadId},
        ${transfer.targetRunId},
        ${transfer.type},
        ${transfer.status},
        ${transfer.sourceProviderInstanceId},
        ${transfer.sourceProviderInstanceId},
        ${transfer.targetProviderInstanceId},
        ${transfer.targetProviderInstanceId},
        ${DateTime.formatIso(transfer.updatedAt)},
        ${encodeJson(transfer)}
      )
    `;
  }
  let ordinal = 0;
  for (let index = 0; index < events.length; ) {
    const messages = [];
    const items = [];
    const positions = [];
    const plans = [];
    let count = 0;
    let bytes = 0;
    while (index < events.length && count < 128 && bytes < 1024 * 1024) {
      const event = events[index++]!;
      if (
        event.threadId !== threadId ||
        (event.type !== "message.updated" &&
          event.type !== "turn-item.updated" &&
          event.type !== "plan.updated") ||
        event.payload.threadId !== threadId ||
        (event.payload.runId !== null && !event.payload.runId.startsWith(IMPORTED_RUN_PREFIX))
      )
        return yield* Effect.die("Unexpected imported history event");
      const payload_json =
        event.type === "turn-item.updated" &&
        event.payload.type !== "user_message" &&
        event.payload.type !== "assistant_message"
          ? encodeTurnItem(event.payload)
          : encodeJson(event.payload);
      bytes += payload_json.length;
      count++;
      if (event.type === "turn-item.updated") {
        const item = event.payload;
        if (item.ordinal !== ++ordinal) return yield* Effect.die("Invalid imported order");
        positions.push({ thread_id: threadId, turn_item_id: item.id, ordinal });
        items.push({
          turn_item_id: item.id,
          thread_id: threadId,
          run_id: item.runId,
          node_id: item.nodeId,
          provider_thread_id: item.providerThreadId,
          provider_turn_id: item.providerTurnId,
          parent_item_id: item.parentItemId,
          ordinal,
          type: item.type,
          status: item.status,
          updated_at: DateTime.formatIso(item.updatedAt),
          payload_json,
          inline_work_output: Number(
            item.type === "dynamic_tool" &&
              (isInlineWorkOutput(payload_json) || homeWidgetIdFromToolItem(item) !== undefined),
          ),
        });
      } else if (event.type === "message.updated") {
        const m = event.payload;
        messages.push({
          message_id: m.id,
          thread_id: threadId,
          run_id: m.runId,
          node_id: m.nodeId,
          role: m.role,
          streaming: Number(m.streaming),
          created_at: DateTime.formatIso(m.createdAt),
          updated_at: DateTime.formatIso(m.updatedAt),
          payload_json,
          search_text: readableSearchText(m.text),
        });
      } else {
        const p = event.payload;
        plans.push({
          plan_id: p.id,
          thread_id: threadId,
          run_id: p.runId,
          node_id: p.nodeId,
          kind: p.kind,
          status: p.status,
          payload_json,
        });
      }
    }
    const writes = [];
    if (isArrayNonEmpty(positions))
      writes.push(sql`INSERT INTO orchestration_v2_turn_item_positions ${sql.insert(positions)}`);
    if (isArrayNonEmpty(messages))
      writes.push(sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert(messages)}`);
    if (isArrayNonEmpty(items))
      writes.push(sql`INSERT INTO orchestration_v2_projection_turn_items ${sql.insert(items)}`);
    if (isArrayNonEmpty(plans))
      writes.push(sql`INSERT INTO orchestration_v2_projection_plans ${sql.insert(plans)}`);
    if (writes.length) yield* sql.batch(writes);
  }
  const last = events.at(-1);
  if (last) {
    const updatedAt = DateTime.formatIso(last.occurredAt);
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET
        updated_at = ${updatedAt},
        payload_json = json_set(payload_json, '$.updatedAt', ${updatedAt})
      WHERE thread_id = ${threadId}
    `;
  }
  return stored;
});
