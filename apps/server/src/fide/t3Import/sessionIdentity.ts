import type * as NodeSqlite from "node:sqlite";
import { AgentSessionScanError, type AgentSessionImportSource, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { FideDatabase } from "../persistence/FideDatabase.ts";
import { T3ReadError } from "./T3StateReader.ts";

// Serialize both import paths across windows, including the final destination check.
export const withImportLock = Semaphore.makeUnsafe(1).withPermits(1);

export class T3ImportedSessions extends Context.Reference<ReadonlySet<string>>(
  "fide/T3ImportedSessions",
  { defaultValue: () => new Set<string>() },
) {}

export const identity = (driver: string, instance: string, native: string) =>
  JSON.stringify([driver, instance, native]);

// Codex carries its native ID in the rollout header. Claude names transcripts
// after the session and Pi resumes directly from the transcript path.
export function alreadyCopied(
  keys: ReadonlySet<string>,
  provider: AgentSessionImportSource["provider"],
  transcript: { readonly providerInstanceId: string; readonly filePath: string },
  header?: {
    readonly type?: string | undefined;
    readonly payload?:
      | { readonly id?: string | undefined; readonly session_id?: string | undefined }
      | undefined;
  },
) {
  if (!keys.size) return false;
  const native =
    provider === "pi"
      ? transcript.filePath
      : provider === "claudeAgent"
        ? transcript.filePath
            .split(/[\\/]/)
            .pop()
            ?.replace(/\.jsonl(?:\.zst)?$/, "")
        : header?.type === "session_meta"
          ? header.payload?.id?.trim() || header.payload?.session_id?.trim()
          : undefined;
  return !!native && keys.has(identity(provider, transcript.providerInstanceId, native));
}

export const rawSessionKey = (source: AgentSessionImportSource) =>
  identity(
    source.provider,
    source.providerInstanceId,
    source.provider === "pi" ? source.filePath : source.providerSessionId,
  );

const Ref = Schema.Struct({
  thread_id: ThreadId,
  driver: Schema.String,
  instance_id: Schema.String,
  native_id: Schema.String,
});
export const encodeThreadIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(ThreadId)));
const decodeRefs = Schema.decodeUnknownSync(Schema.Array(Ref));
const key = (r: typeof Ref.Type) => identity(r.driver, r.instance_id, r.native_id);

export const importedSessionKeys = Effect.gen(function* () {
  const { sql } = yield* FideDatabase;
  const rows = yield* sql<
    typeof Ref.Type
  >`SELECT driver, instance_id, native_id, thread_id FROM t3_import_sessions`;
  if (!rows.length) return new Set<string>();
  const main = yield* SqlClient.SqlClient;
  const committed = new Set(
    (yield* main<{
      thread_id: string;
    }>`SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id IN
        (SELECT value FROM json_each(${encodeThreadIds(rows.map((r) => r.thread_id))}))`).map(
      (r) => r.thread_id,
    ),
  );
  return new Set(rows.filter((row) => committed.has(row.thread_id)).map(key));
}).pipe(
  Effect.mapError((cause) => new AgentSessionScanError({ operation: "read-projects", cause })),
);

export const sessionMatches = Effect.fn("T3Import.sessionMatches")(function* (
  db: NodeSqlite.DatabaseSync,
) {
  const refs = yield* Effect.try({
    try: () =>
      decodeRefs(
        db
          .prepare(`
      SELECT DISTINCT pt.thread_id, pt.driver, pt.provider_instance_id AS instance_id,
        json_extract(pt.payload_json,'$.nativeThreadRef.nativeId') AS native_id
      FROM orchestration_v2_projection_provider_threads pt
      JOIN orchestration_v2_projection_threads t ON t.thread_id=pt.thread_id
      WHERE t.deleted_at IS NULL AND pt.driver IN ('codex','claudeAgent','pi')
        AND json_extract(pt.payload_json,'$.nativeThreadRef.nativeId') IS NOT NULL
    `)
          .all(),
      ),
    catch: () =>
      new T3ReadError({
        message: "Could not verify T3 session identities. Update Fide before importing.",
      }),
  });
  const sql = yield* SqlClient.SqlClient;
  const raw = yield* sql<typeof Ref.Type>`
    SELECT pt.thread_id, pt.driver, pt.provider_instance_id AS instance_id,
      json_extract(pt.payload_json,'$.nativeThreadRef.nativeId') AS native_id
    FROM orchestration_v2_projection_provider_threads pt
    JOIN orchestration_v2_projection_threads t ON t.thread_id=pt.thread_id
    WHERE t.deleted_at IS NULL AND pt.thread_id GLOB 'import:*'
      AND json_extract(pt.payload_json,'$.nativeThreadRef.nativeId') IS NOT NULL
  `;
  const already = new Set(raw.map(key));
  const owners = Map.groupBy(refs, key);
  const skipped = new Map<ThreadId, "alreadyImported" | "ambiguous" | "unavailable">();
  const byThread = Map.groupBy(refs, (ref) => ref.thread_id);
  for (const [id, sources] of byThread) {
    const matches = sources.filter((source) => already.has(key(source)));
    if (matches.length > 0)
      skipped.set(
        id,
        sources.length === 1 && owners.get(key(matches[0]!))?.length === 1
          ? "alreadyImported"
          : "ambiguous",
      );
  }
  return { skipped, byThread };
});
