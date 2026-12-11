import type * as NodeSqlite from "node:sqlite";
import {
  IsoDateTime,
  OrchestrationV2RunStatus,
  OrchestrationV2UserMessageInputIntent,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { createOrchestrationV2TurnItemVisibility } from "@t3tools/shared/orchestrationV2Timeline";
import * as Schema from "effect/Schema";

export class UnreadableConversation extends Schema.TaggedError<UnreadableConversation>()(
  "UnreadableConversation",
  { message: Schema.String },
) {}

const decodeRun = Schema.decodeUnknownSync(
  Schema.Struct({
    id: RunId,
    ordinal: Schema.Number,
    status: OrchestrationV2RunStatus,
    startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
    completedAt: Schema.NullOr(IsoDateTime),
    cancelled: Schema.BooleanFromBit,
  }),
);
const decodeItem = Schema.decodeUnknownSync(
  Schema.Struct({
    type: Schema.Literals(["user_message", "assistant_message"]),
    runId: Schema.NullOr(RunId),
    inputIntent: Schema.NullOr(OrchestrationV2UserMessageInputIntent),
    text: Schema.String,
    createdAt: IsoDateTime,
  }),
);
const decodeParent = Schema.decodeUnknownSync(
  Schema.Struct({
    threadId: ThreadId,
    runId: RunId,
    createdAt: IsoDateTime,
    members: Schema.NullOr(Schema.fromJsonString(Schema.Array(RunId))),
  }),
);

export function readVisibleMessages(db: NodeSqlite.DatabaseSync, id: ThreadId) {
  const seen = new Set<ThreadId>();
  const segments = [];
  let current = id;
  let cutoff: ReturnType<typeof decodeParent> | undefined;
  while (true) {
    if (seen.has(current)) throw new UnreadableConversation({ message: "Cyclic T3 fork" });
    seen.add(current);
    const runs = db
      .prepare(`SELECT r.run_id AS id, r.ordinal, r.status,
      json_extract(r.payload_json,'$.startedAt') AS startedAt, r.completed_at AS completedAt,
      EXISTS(SELECT 1 FROM orchestration_v2_projection_run_attempts a
        WHERE a.run_id=r.run_id AND a.status='cancelled') AS cancelled
      FROM orchestration_v2_projection_runs r WHERE r.thread_id=?`)
      .all(current)
      .map((r) => decodeRun(r));
    const boundary = cutoff && runs.find((r) => r.id === cutoff?.runId);
    if (cutoff && !boundary) throw new UnreadableConversation({ message: "Missing T3 fork point" });
    const membership = cutoff?.members && new Set(cutoff.members);
    const inheritedImport =
      !!cutoff &&
      db
        .prepare(
          "SELECT json_extract(payload_json,'$.historyOrigin') AS origin FROM orchestration_v2_projection_threads WHERE thread_id=?",
        )
        .get(current)?.origin === "v1_import";
    const included = new Set<RunId>();
    const visibleRuns = [];
    for (const run of runs) {
      if ((boundary && run.ordinal > boundary.ordinal) || (membership && !membership.has(run.id)))
        continue;
      // A later rewind in the parent cannot change the history the fork inherited.
      if (cutoff && run.status === "rolled_back") {
        if (
          !membership &&
          run.completedAt &&
          Date.parse(run.completedAt) < Date.parse(cutoff.createdAt)
        )
          continue;
        if (run.cancelled) visibleRuns.push({ ...run, status: "cancelled" as const });
      } else visibleRuns.push(run);
      included.add(run.id);
    }
    const visible = createOrchestrationV2TurnItemVisibility({
      runs: visibleRuns,
      attempts: [],
      items: [],
    });
    const rows = db
      .prepare(`SELECT type, run_id AS runId, json_extract(payload_json,'$.text') AS text,
      json_extract(payload_json,'$.inputIntent') AS inputIntent,
      coalesce(json_extract(payload_json,'$.startedAt'),updated_at) AS createdAt
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id=? AND type IN ('user_message','assistant_message')
        AND coalesce(json_extract(payload_json,'$.streaming'),0)=0
      ORDER BY ordinal,turn_item_id`)
      .all(current);
    segments.push(
      rows.flatMap((row) => {
        const item = decodeItem(row);
        if (item.runId === null ? cutoff && !inheritedImport : !included.has(item.runId)) return [];
        if (
          !visible({
            type: item.type,
            runId: item.runId,
            nodeId: null,
            ...(item.inputIntent ? { inputIntent: item.inputIntent } : {}),
          })
        )
          return [];
        return [
          {
            role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
            text: item.text,
            createdAt: item.createdAt,
          },
        ];
      }),
    );
    const parent = db
      .prepare(`SELECT *, json_extract(payload_json,'$.forkedFrom.threadId') AS threadId,
      json_extract(payload_json,'$.forkedFrom.runId') AS runId, json_extract(payload_json,'$.createdAt') AS createdAt
      FROM orchestration_v2_projection_threads WHERE thread_id=? AND json_extract(payload_json,'$.forkedFrom.type')='run'
      AND json_extract(payload_json,'$.lineage.sideChat') IS NOT 1`)
      .get(current);
    if (!parent) break;
    // Before upstream migration 116, membership was derived solely from the fork time.
    cutoff = decodeParent({ ...parent, members: parent.fork_run_ids_json ?? null });
    current = cutoff.threadId;
  }
  return segments.reverse().flat();
}
