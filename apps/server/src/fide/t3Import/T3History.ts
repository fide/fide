import type * as NodeSqlite from "node:sqlite";
import {
  ChatAttachment,
  DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  type FideT3ImportContentOptions,
  IsoDateTime,
  OrchestrationV2TurnItemJson,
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
    requestedAt: Schema.NullOr(IsoDateTime),
    startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
    completedAt: Schema.NullOr(IsoDateTime),
    cancelled: Schema.BooleanFromBit,
  }),
);
export type ImportedSourceRun = ReturnType<typeof decodeRun>;
export type SourceForkLink = ReturnType<typeof decodeParent>;
const decodeActivity = Schema.decodeUnknownSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const itemMetadata = {
  type: Schema.Literals([
    "user_message",
    "assistant_message",
    "file_change",
    "command_execution",
    "file_search",
    "web_search",
    "dynamic_tool",
    "proposed_plan",
    "todo_list",
  ]),
  runId: Schema.NullOr(RunId),
  inputIntent: Schema.NullOr(OrchestrationV2UserMessageInputIntent),
};
const decodeCount = Schema.decodeUnknownSync(
  Schema.Struct({ ...itemMetadata, attachments: Schema.Number }),
);
const decodeItem = Schema.decodeUnknownSync(
  Schema.Struct({
    ...itemMetadata,
    attachments: Schema.NullOr(Schema.fromJsonString(Schema.Array(ChatAttachment))),
    activity: Schema.NullOr(Schema.String),
    text: Schema.NullOr(Schema.String),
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

export function historyTypes(content: FideT3ImportContentOptions) {
  return new Set([
    "user_message",
    "assistant_message",
    ...(content.plans ? ["proposed_plan", "todo_list"] : []),
    ...(content.toolHistory
      ? ["command_execution", "dynamic_tool", "file_search", "web_search"]
      : []),
    ...(content.fileChanges ? ["file_change"] : []),
  ]);
}

type PreviewBudget = { remaining: number; deadline: number };

// Share visibility and fork boundaries. Counting never retrieves message text or tool output.
function visibleRows<
  T extends Pick<ReturnType<typeof decodeItem>, "type" | "runId" | "inputIntent">,
>(
  db: NodeSqlite.DatabaseSync,
  id: ThreadId,
  types: string,
  attachments: boolean,
  fields: string,
  decode: (row: unknown) => T,
  preview?: PreviewBudget,
  initialCutoff?: ReturnType<typeof decodeParent>,
) {
  const seen = new Set<ThreadId>();
  const segments: T[][] = [];
  let current = id;
  let cutoff: ReturnType<typeof decodeParent> | undefined = initialCutoff;
  history: while (true) {
    if (seen.has(current)) throw new UnreadableConversation({ message: "Cyclic T3 fork" });
    seen.add(current);
    const runRows = db
      .prepare(`SELECT r.run_id AS id, r.ordinal, r.status,
      coalesce(json_extract(r.payload_json,'$.requestedAt'),json_extract(r.payload_json,'$.startedAt'),r.completed_at) AS requestedAt,
      json_extract(r.payload_json,'$.startedAt') AS startedAt, r.completed_at AS completedAt,
      EXISTS(SELECT 1 FROM orchestration_v2_projection_run_attempts a
        WHERE a.run_id=r.run_id AND a.status='cancelled') AS cancelled
      FROM orchestration_v2_projection_runs r WHERE r.thread_id=?`)
      .iterate(current);
    const runs = [];
    for (const row of runRows) {
      if (preview && performance.now() >= preview.deadline) break history;
      runs.push(decodeRun(row));
    }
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
      .prepare(`SELECT type, run_id AS runId, json_extract(payload_json,'$.inputIntent') AS inputIntent, ${fields}
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id=? AND type IN (SELECT value FROM json_each(?))
        AND coalesce(json_extract(payload_json,'$.streaming'),0)=0
      ${preview ? "" : "ORDER BY ordinal,turn_item_id"}`)
      .iterate(Number(attachments), current, types);
    const segment: T[] = [];
    segments.push(segment);
    for (const row of rows) {
      if (preview && performance.now() >= preview.deadline) break history;
      const item = decode(row);
      if (item.runId === null ? cutoff && !inheritedImport : !included.has(item.runId)) continue;
      if (
        !visible({
          type: item.type,
          runId: item.runId,
          nodeId: null,
          ...(item.inputIntent ? { inputIntent: item.inputIntent } : {}),
        })
      )
        continue;
      segment.push(item);
      if (preview && --preview.remaining === 0) break history;
    }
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

export function countVisibleHistory(
  db: NodeSqlite.DatabaseSync,
  id: ThreadId,
  content: FideT3ImportContentOptions,
  budget: PreviewBudget,
) {
  return visibleRows(
    db,
    id,
    JSON.stringify([...historyTypes(content)]),
    content.attachments,
    `CASE WHEN ? AND type='user_message' THEN coalesce(json_array_length(payload_json,'$.attachments'),0) ELSE 0 END AS attachments`,
    decodeCount,
    budget,
  );
}

export function readForkLink(db: NodeSqlite.DatabaseSync, id: ThreadId): SourceForkLink | null {
  const parent = db
    .prepare(`SELECT *, json_extract(payload_json,'$.forkedFrom.threadId') AS threadId,
    json_extract(payload_json,'$.forkedFrom.runId') AS runId, json_extract(payload_json,'$.createdAt') AS createdAt
    FROM orchestration_v2_projection_threads WHERE thread_id=? AND json_extract(payload_json,'$.forkedFrom.type')='run'
    AND json_extract(payload_json,'$.lineage.sideChat') IS NOT 1`)
    .get(id);
  if (!parent) return null;
  return decodeParent({ ...parent, members: parent.fork_run_ids_json ?? null });
}

export function readOwnHistory(
  db: NodeSqlite.DatabaseSync,
  id: ThreadId,
  content = DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  copied: readonly { type: string }[] = [],
  keepRolledBackRunIds?: ReadonlySet<RunId>,
) {
  const requested = historyTypes(content);
  const retained = new Map<string, number>();
  for (const { type } of copied) {
    if (!requested.has(type)) retained.set(type, (retained.get(type) ?? 0) + 1);
  }
  const types = JSON.stringify([...requested, ...retained.keys()]);
  const runRows = db
    .prepare(`SELECT r.run_id AS id, r.ordinal, r.status,
    coalesce(json_extract(r.payload_json,'$.requestedAt'),json_extract(r.payload_json,'$.startedAt'),r.completed_at) AS requestedAt,
    json_extract(r.payload_json,'$.startedAt') AS startedAt, r.completed_at AS completedAt,
    EXISTS(SELECT 1 FROM orchestration_v2_projection_run_attempts a
      WHERE a.run_id=r.run_id AND a.status='cancelled') AS cancelled
    FROM orchestration_v2_projection_runs r WHERE r.thread_id=? ORDER BY r.ordinal, r.run_id`)
    .all(id);
  const runs = runRows.map((row) => decodeRun(row));
  const visibleRuns: ImportedSourceRun[] = [];
  const keptRuns: ImportedSourceRun[] = [];
  const keptRunIds = new Set<RunId>();
  for (const run of runs) {
    if (run.status === "rolled_back") {
      if (keepRolledBackRunIds?.has(run.id)) {
        keptRuns.push(run);
        keptRunIds.add(run.id);
        visibleRuns.push(run.cancelled ? { ...run, status: "cancelled" as const } : { ...run, status: "completed" as const });
      }
      continue;
    }
    if (run.status === "queued" || run.status === "preparing" || run.status === "starting" || run.status === "running" || run.status === "waiting")
      continue;
    if (run.status === "cancelled" && run.startedAt === null) continue;
    visibleRuns.push(run);
    keptRuns.push(run);
    keptRunIds.add(run.id);
  }
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: visibleRuns,
    attempts: [],
    items: [],
  });
  const rows = db
    .prepare(`SELECT type, run_id AS runId, json_extract(payload_json,'$.inputIntent') AS inputIntent,
      json_extract(payload_json,'$.text') AS text,
      CASE WHEN ? AND type='user_message' THEN json_extract(payload_json,'$.attachments') END AS attachments,
      CASE WHEN type NOT IN ('user_message','assistant_message') THEN payload_json END AS activity,
      coalesce(json_extract(payload_json,'$.startedAt'),updated_at) AS createdAt
    FROM orchestration_v2_projection_turn_items
    WHERE thread_id=? AND type IN (SELECT value FROM json_each(?))
      AND coalesce(json_extract(payload_json,'$.streaming'),0)=0
    ORDER BY ordinal,turn_item_id`)
    .all(Number(content.attachments), id, types);
  const items = [];
  for (const row of rows) {
    const item = decodeItem(row);
    if (item.runId !== null && !keptRunIds.has(item.runId)) continue;
    if (
      !visible({
        type: item.type,
        runId: item.runId,
        nodeId: null,
        ...(item.inputIntent ? { inputIntent: item.inputIntent } : {}),
      })
    )
      continue;
    const activity = item.activity === null ? null : decodeActivity(item.activity);
    if (activity && activity.type !== item.type)
      throw new UnreadableConversation({ message: "Invalid T3 activity" });
    if (!activity && item.text === null)
      throw new UnreadableConversation({ message: "Missing T3 message" });
    items.push({
      type: item.type,
      sourceRunId: item.runId,
      activity,
      attachments: item.attachments ?? [],
      role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
      text: item.text ?? "",
      createdAt: item.createdAt,
    });
  }
  const filtered = retained.size
    ? items.filter(({ type }) => {
        if (requested.has(type)) return true;
        const count = retained.get(type) ?? 0;
        if (!count) return false;
        retained.set(type, count - 1);
        return true;
      })
    : items;
  return { runs: keptRuns, items: filtered };
}

export function readFlattenedWithOwnRuns(
  db: NodeSqlite.DatabaseSync,
  id: ThreadId,
  forkLink: SourceForkLink,
  content = DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  copied: readonly { type: string }[] = [],
  keepRolledBackRunIds?: ReadonlySet<RunId>,
) {
  const requested = historyTypes(content);
  const retained = new Map<string, number>();
  for (const { type } of copied) {
    if (!requested.has(type)) retained.set(type, (retained.get(type) ?? 0) + 1);
  }
  const types = JSON.stringify([...requested, ...retained.keys()]);
  const inherited = visibleRows(
    db,
    forkLink.threadId,
    types,
    content.attachments,
    `json_extract(payload_json,'$.text') AS text,
      CASE WHEN ? AND type='user_message' THEN json_extract(payload_json,'$.attachments') END AS attachments,
      CASE WHEN type NOT IN ('user_message','assistant_message') THEN payload_json END AS activity,
      coalesce(json_extract(payload_json,'$.startedAt'),updated_at) AS createdAt`,
    decodeItem,
    undefined,
    forkLink,
  ).map((item) => {
    const activity = item.activity === null ? null : decodeActivity(item.activity);
    if (activity && activity.type !== item.type)
      throw new UnreadableConversation({ message: "Invalid T3 activity" });
    if (!activity && item.text === null)
      throw new UnreadableConversation({ message: "Missing T3 message" });
    return {
      type: item.type,
      sourceRunId: null as RunId | null,
      activity,
      attachments: item.attachments ?? [],
      role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
      text: item.text ?? "",
      createdAt: item.createdAt,
    };
  });
  const own = readOwnHistory(db, id, content, [], keepRolledBackRunIds);
  const combined = [...inherited, ...own.items];
  const filtered = retained.size
    ? combined.filter(({ type }) => {
        if (requested.has(type)) return true;
        const count = retained.get(type) ?? 0;
        if (!count) return false;
        retained.set(type, count - 1);
        return true;
      })
    : combined;
  return { runs: own.runs, items: filtered };
}

export function readVisibleHistory(
  db: NodeSqlite.DatabaseSync,
  id: ThreadId,
  content = DEFAULT_FIDE_T3_IMPORT_CONTENT_OPTIONS,
  copied: readonly { type: string }[] = [],
) {
  const requested = historyTypes(content);
  // Previously copied activities still occupy positions when a later import selects fewer types.
  const retained = new Map<string, number>();
  for (const { type } of copied) {
    if (!requested.has(type)) retained.set(type, (retained.get(type) ?? 0) + 1);
  }
  const types = JSON.stringify([...requested, ...retained.keys()]);
  const history = visibleRows(
    db,
    id,
    types,
    content.attachments,
    `json_extract(payload_json,'$.text') AS text,
      CASE WHEN ? AND type='user_message' THEN json_extract(payload_json,'$.attachments') END AS attachments,
      CASE WHEN type NOT IN ('user_message','assistant_message') THEN payload_json END AS activity,
      coalesce(json_extract(payload_json,'$.startedAt'),updated_at) AS createdAt`,
    decodeItem,
  ).map((item) => {
    const activity = item.activity === null ? null : decodeActivity(item.activity);
    if (activity && activity.type !== item.type)
      throw new UnreadableConversation({ message: "Invalid T3 activity" });
    if (!activity && item.text === null)
      throw new UnreadableConversation({ message: "Missing T3 message" });
    return {
      type: item.type,
      activity,
      attachments: item.attachments ?? [],
      role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
      text: item.text ?? "",
      createdAt: item.createdAt,
    };
  });
  if (!retained.size) return history;
  return history.filter(({ type }) => {
    if (requested.has(type)) return true;
    const count = retained.get(type) ?? 0;
    if (!count) return false;
    retained.set(type, count - 1);
    return true;
  });
}
