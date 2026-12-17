// oxlint-disable effecttsgo/node-builtin-import -- Copy files locally between the two attachment stores.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type * as NodeSqlite from "node:sqlite";
import {
  EventId,
  MessageId,
  NodeId,
  OrchestrationV2TurnItemJson,
  OrchestrationV2ConversationMessageJson,
  PlanId,
  PositiveInt,
  ProviderInstanceId,
  RunId,
  TurnItemId,
  ChatAttachment,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ThreadId,
  type FideT3ImportContentOptions,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import {
  createDeterministicAttachmentId,
  resolveAttachmentPath,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import { importedMessageEvents } from "../../orchestration-v2/importedHistory.ts";
import { historyTypes, type ImportedSourceRun, type readVisibleHistory } from "./T3History.ts";
import { T3ReadError } from "./T3StateReader.ts";

export const IMPORTED_RUN_PREFIX = "fide:t3-run:";
export const IMPORTED_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("fide_t3_import");

export function importedRunId(threadId: ThreadId, sourceRunId: RunId): RunId {
  return RunId.make(`${IMPORTED_RUN_PREFIX}${threadId}:${sourceRunId}`);
}

export function buildImportedRuns(
  threadId: ThreadId,
  sourceRuns: readonly ImportedSourceRun[],
  modelSelection: ModelSelection,
  fallbackAt: DateTime.Utc,
  messageByRun: ReadonlyMap<RunId, MessageId>,
): OrchestrationV2Run[] {
  return sourceRuns.map((run, index) => {
    const id = importedRunId(threadId, run.id);
    const requestedAt = run.requestedAt ? DateTime.makeUnsafe(run.requestedAt) : fallbackAt;
    const completedAt = run.completedAt ? DateTime.makeUnsafe(run.completedAt) : null;
    return {
      id,
      threadId,
      ordinal: PositiveInt.make(index + 1),
      providerInstanceId: IMPORTED_PROVIDER_INSTANCE_ID,
      modelSelection,
      providerThreadId: null,
      userMessageId: messageByRun.get(id) ?? MessageId.make(`${threadId}:run:${index}`),
      rootNodeId: null,
      activeAttemptId: null,
      status: run.status,
      requestedAt,
      startedAt: run.startedAt,
      completedAt,
      checkpointId: null,
      contextHandoffId: null,
    };
  });
}

export const encodeItemIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(TurnItemId)));
const toolText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

function importedAttachmentId(
  threadId: ThreadId,
  attachment: Pick<ChatAttachment, "id" | "type" | "name">,
): string | null {
  return createDeterministicAttachmentId(
    threadId,
    `t3-import:${attachment.id}`,
    attachment.type === "file" ? NodePath.extname(attachment.name) : undefined,
  );
}

// Migration: earlier imports replaced the first UUID in a random attachment ID. For UUID thread
// IDs that UUID is in the thread segment, so the random one survived. Their copies are
// recognized by the deterministic part. Remove once existing imports have been rescanned.
const LEGACY_RANDOM_UUID = "00000000-0000-4000-8000-000000000000";

function legacyAttachmentUuid(threadId: ThreadId, sourceAttachmentId: string): string {
  const bytes = NodeCrypto.createHash("sha256")
    .update(threadId)
    .update("\0")
    .update(sourceAttachmentId)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function legacyImportedAttachmentId(
  threadId: ThreadId,
  attachment: Pick<ChatAttachment, "id" | "type" | "name">,
): RegExp | null {
  const id = importedAttachmentId(threadId, attachment);
  const segment = toSafeThreadAttachmentSegment(threadId);
  if (!id || !segment) return null;
  // Segments and suffixes hold only [a-z0-9_-], so the ID needs no regex escaping.
  const sample = `${segment}-${LEGACY_RANDOM_UUID}${id.slice(segment.length + 37)}`;
  const legacy = sample.replace(UUID_PATTERN, legacyAttachmentUuid(threadId, attachment.id));
  return new RegExp(`^${legacy.replace(LEGACY_RANDOM_UUID, UUID_PATTERN.source)}$`);
}

function isImportedCopy(threadId: ThreadId, file: ChatAttachment, id: string) {
  return (
    id === importedAttachmentId(threadId, file) ||
    legacyImportedAttachmentId(threadId, file)?.test(id) === true
  );
}

async function sameBytes(a: string, b: string) {
  try {
    const [left, right] = await Promise.all([NodeFSP.readFile(a), NodeFSP.readFile(b)]);
    return left.equals(right);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function copyAttachment(
  db: NodeSqlite.DatabaseSync,
  directory: string,
  threadId: ThreadId,
  attachment: ChatAttachment,
  unrecognized: ChatAttachment[],
): Promise<{ attachment: ChatAttachment; existing: boolean } | null> {
  const file = db.location();
  if (!file) return null;
  const source = NodePath.join(NodePath.dirname(file), "attachments");
  const id = importedAttachmentId(threadId, attachment);
  if (!id) throw new Error("Invalid destination thread");
  const copy = { ...attachment, id };
  const from = resolveAttachmentPath({ attachmentsDir: source, attachment });
  const to = resolveAttachmentPath({ attachmentsDir: directory, attachment: copy });
  if (!from || !to) return null;
  try {
    if (!(await NodeFSP.lstat(source)).isDirectory()) return null;
    const stat = await NodeFSP.lstat(from);
    if (!stat.isFile() || stat.size !== attachment.sizeBytes) return null;
    await NodeFSP.access(from, NodeFSP.constants.R_OK);
  } catch {
    return null;
  }
  // Migration: copies from the earliest imports have random IDs. Only identical bytes show which
  // source file one holds, since several files can share a name, type, and size.
  for (const [index, other] of unrecognized.entries()) {
    if (
      other.type !== attachment.type ||
      other.name !== attachment.name ||
      other.mimeType !== attachment.mimeType ||
      other.sizeBytes !== attachment.sizeBytes
    )
      continue;
    const path = resolveAttachmentPath({ attachmentsDir: directory, attachment: other });
    if (path && (await sameBytes(from, path))) {
      unrecognized.splice(index, 1);
      return { attachment: other, existing: true };
    }
  }
  try {
    const existing = await NodeFSP.lstat(to);
    if (existing.isFile() && existing.size === attachment.sizeBytes)
      return { attachment: copy, existing: false };
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  await NodeFSP.copyFile(from, to, NodeFSP.constants.COPYFILE_EXCL);
  return { attachment: copy, existing: false };
}

export type CopiedItem = {
  turn_item_id: TurnItemId;
  run_id?: RunId | null;
  type: string;
  text: string | null;
  attachments: string | null;
  activity: string | null;
  ordinal: number;
};

type HistoryRepair =
  | "insert"
  | { id: TurnItemId; attach: readonly ChatAttachment[]; move: boolean; edited: boolean };
const decodeAttachments = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(ChatAttachment)),
);

// Compare exactly the transcript we persist, including redacted tool output and
// local IDs. Raw T3 payloads carry session and run fields that cannot match Fide.
function activityPayload(
  item: OrchestrationV2TurnItem,
  threadId: ThreadId,
  id: TurnItemId,
  ordinal: number,
  runId: RunId | null = null,
): OrchestrationV2TurnItem {
  const common = {
    id,
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    title: item.title,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    updatedAt: item.updatedAt,
    status:
      item.status === "failed" || item.status === "cancelled" || item.status === "interrupted"
        ? item.status
        : ("completed" as const),
  };

  switch (item.type) {
    case "proposed_plan":
    case "todo_list":
      return { ...item, ...common, planId: PlanId.make(id) };
    case "command_execution":
      return {
        ...common,
        type: item.type,
        input: item.input,
        output: item.output,
        exitCode: item.exitCode,
        outputIndicatesFailure: item.outputIndicatesFailure,
      };
    case "dynamic_tool":
      // Keep a transcript, never restore interactive MCP apps or renderable tool payloads.
      return {
        ...common,
        type: item.type,
        toolName: item.toolName,
        input: toolText(item.input),
        output: item.output === undefined ? undefined : toolText(item.output),
      };
    case "file_change":
    case "file_search":
    case "web_search":
      return { ...item, ...common };
    default:
      throw new T3ReadError({ message: "Unsupported T3 history item." });
  }
}
function appendActivity(
  events: OrchestrationV2DomainEvent[],
  item: OrchestrationV2TurnItem,
  threadId: ThreadId,
  id: TurnItemId,
  ordinal: number,
  runId: RunId | null = null,
) {
  const payload = activityPayload(item, threadId, id, ordinal, runId);
  const event = { threadId, occurredAt: item.updatedAt };
  if (payload.type === "proposed_plan" || payload.type === "todo_list") {
    const plan = {
      id: payload.planId,
      threadId,
      runId,
      nodeId: NodeId.make(id),
      status: "completed" as const,
    };
    events.push({
      ...event,
      type: "plan.updated",
      id: EventId.make(id + ":plan"),
      payload:
        payload.type === "proposed_plan"
          ? { ...plan, kind: payload.type, markdown: payload.markdown }
          : { ...plan, kind: payload.type, steps: payload.steps, explanation: payload.explanation },
    });
  }
  events.push({ ...event, type: "turn-item.updated", id: EventId.make(id), payload });
}
const encodeActivity = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));

export function compareHistory(
  history: ReturnType<typeof readVisibleHistory>,
  copied: readonly CopiedItem[],
  threadId: ThreadId,
  content: FideT3ImportContentOptions,
) {
  const requested = historyTypes(content);
  const repairs = new Map<number, HistoryRepair>();
  let cursor = 0;
  for (const [index, entry] of history.entries()) {
    const current = copied[cursor];
    if (entry.activity && current?.type !== entry.type) {
      repairs.set(index, "insert");
      continue;
    }
    if (!current) return { start: index, repairs, syncAttachments: content.attachments };
    if (entry.type !== current.type) return null;
    const move = index !== cursor;
    const edited = entry.activity
      ? requested.has(entry.type) &&
        encodeActivity(
          activityPayload(
            entry.activity,
            threadId,
            current.turn_item_id,
            current.ordinal,
            current.run_id ?? null,
          ),
        ) !== current.activity
      : entry.text !== current.text;
    const prior =
      content.attachments && current.attachments ? decodeAttachments(current.attachments) : [];
    const attach = entry.attachments.filter(
      (file) => !prior.some((item) => isImportedCopy(threadId, file, item.id)),
    );
    const removed = prior.some(
      (item) => !entry.attachments.some((file) => isImportedCopy(threadId, file, item.id)),
    );
    if (attach.length || removed || move || edited)
      repairs.set(index, { id: current.turn_item_id, attach, move, edited });
    cursor++;
  }
  return cursor === copied.length
    ? { start: history.length, repairs, syncAttachments: content.attachments }
    : null;
}

const decodeTurnItem = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2TurnItemJson),
);
const decodeMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);

export const historyEvents = Effect.fn("T3Import.historyEvents")(function* (
  db: NodeSqlite.DatabaseSync,
  history: readonly (ReturnType<typeof readVisibleHistory>[number] & {
    readonly sourceRunId?: RunId | null;
  })[],
  threadId: ThreadId,
  directory?: string,
  change?: NonNullable<ReturnType<typeof compareHistory>>,
  runIdMap?: ReadonlyMap<RunId, RunId>,
) {
  const events: OrchestrationV2DomainEvent[] = [];
  const messageByRun = new Map<RunId, MessageId>();
  const start = change?.start ?? 0;
  const existing = new Map<TurnItemId, { item: string; message: string | null }>();
  if (change?.repairs.size) {
    const sql = yield* SqlClient.SqlClient;
    const ids = [...change.repairs.values()].flatMap((r) => (r === "insert" ? [] : [r.id]));
    const rows = yield* sql<{ id: TurnItemId; item: string; message: string | null }>`
      SELECT t.turn_item_id AS id, t.payload_json AS item, m.payload_json AS message
      FROM orchestration_v2_projection_turn_items t
      LEFT JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id
        AND m.message_id=json_extract(t.payload_json,'$.messageId')
      WHERE t.thread_id=${threadId} AND (t.run_id IS NULL OR t.run_id GLOB ${IMPORTED_RUN_PREFIX + "*"})
        AND t.turn_item_id IN (SELECT value FROM json_each(${encodeItemIds(ids)}))`;
    for (const row of rows) existing.set(row.id, row);
  }
  const missing: string[] = [];
  for (const [index, entry] of history.entries()) {
    const repair = change?.repairs.get(index);
    if (index < start && !repair) continue;
    const pending = repair && repair !== "insert" ? repair.attach : entry.attachments;
    const row = repair && repair !== "insert" ? existing.get(repair.id) : undefined;
    if (repair && repair !== "insert" && !row) return null;
    if (entry.activity && repair && repair !== "insert" && repair.edited) {
      appendActivity(events, entry.activity, threadId, repair.id, index + 1);
      continue;
    }
    const message =
      row?.message && !entry.activity ? yield* decodeMessage(row.message).pipe(Effect.orDie) : null;
    const unrecognized = (change?.syncAttachments ? (message?.attachments ?? []) : []).filter(
      (item) => !entry.attachments.some((file) => isImportedCopy(threadId, file, item.id)),
    );
    const copies: ChatAttachment[] = [];
    for (const file of pending) {
      if (!directory)
        return yield* new T3ReadError({ message: "Fide has no attachment directory." });
      const copy = yield* Effect.tryPromise({
        try: () => copyAttachment(db, directory, threadId, file, unrecognized),
        catch: () =>
          new T3ReadError({
            message:
              "Couldn’t save an attachment in Fide. Check permissions and disk space, then retry.",
          }),
      });
      if (!copy) missing.push(file.name);
      else if (!copy.existing) copies.push(copy.attachment);
    }
    if (row && repair && repair !== "insert") {
      const payload = yield* decodeTurnItem(row.item).pipe(Effect.orDie);
      const event = { threadId, occurredAt: payload.updatedAt };
      if (copies.length || repair.edited || unrecognized.length) {
        if (!message || (payload.type !== "user_message" && payload.type !== "assistant_message"))
          return null;
        const attachments = [
          ...message.attachments.filter((item) => !unrecognized.includes(item)),
          ...copies,
        ];
        events.push({
          ...event,
          type: "message.updated",
          id: EventId.make(message.id),
          payload: { ...message, text: entry.text, attachments },
        });
        events.push({
          ...event,
          type: "turn-item.updated",
          id: EventId.make(payload.id),
          payload:
            payload.type === "user_message"
              ? { ...payload, text: entry.text, attachments }
              : { ...payload, text: entry.text },
        });
      } else if (repair.move) {
        events.push({
          ...event,
          type: "turn-item.updated",
          id: EventId.make(payload.id),
          payload,
        });
      }
      continue;
    }
    const runId =
      entry.sourceRunId && runIdMap ? (runIdMap.get(entry.sourceRunId) ?? null) : null;
    const item = entry.activity;
    if (!item) {
      const created = importedMessageEvents({
        prefix: "fide",
        threadId,
        index,
        message: { ...entry, attachments: copies },
      });
      for (const ev of created) {
        if (runId !== null && (ev.type === "message.updated" || ev.type === "turn-item.updated")) {
          if (ev.type === "message.updated" && ev.payload.role === "user" && !messageByRun.has(runId))
            messageByRun.set(runId, ev.payload.id);
          events.push({ ...ev, payload: { ...ev.payload, runId } } as OrchestrationV2DomainEvent);
        } else {
          events.push(ev);
        }
      }
      continue;
    }
    const id = TurnItemId.make(
      repair === "insert"
        ? `fide:restored:${threadId}:${item.id}`
        : `fide:activity:${threadId}:${index}`,
    );
    appendActivity(events, item, threadId, id, index + 1, runId);
  }
  return { events, missing, messageByRun };
});
