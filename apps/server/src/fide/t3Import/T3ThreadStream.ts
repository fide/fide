import type { OrchestrationV2ThreadStreamItem } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

type Snapshot = Extract<OrchestrationV2ThreadStreamItem, { kind: "snapshot" }>;

// The reset is a persisted projection event. Stock clients skip unknown events, so
// replace the affected stream prefix with a snapshot, including on cursor replay.
export function snapshotImportedHistory<E, R>(load: () => Effect.Effect<Snapshot, E, R>) {
  return Stream.mapAccumArrayEffect(
    () => -1,
    (
      through,
      items: readonly [OrchestrationV2ThreadStreamItem, ...OrchestrationV2ThreadStreamItem[]],
    ) => {
      const fresh =
        through < 0
          ? items
          : items.filter((item) => !("sequence" in item) || item.sequence > through);
      if (
        !fresh.some(
          (item) =>
            item.kind === "event" &&
            (item.event.type === "thread.imported-history-cleared" ||
              (item.event.type === "thread.created" &&
                item.event.payload.historyOrigin === "v1_import")),
        )
      ) {
        return Effect.succeed([through, fresh] as const);
      }
      return Effect.map(
        load(),
        (snapshot) =>
          [
            snapshot.snapshotSequence,
            [
              snapshot,
              ...fresh.filter(
                (item) => "sequence" in item && item.sequence > snapshot.snapshotSequence,
              ),
            ],
          ] as const,
      );
    },
  );
}
