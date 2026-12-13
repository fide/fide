import type { OrchestrationV2Run, OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { MessagesTimelineRow } from "~/components/chat/MessagesTimeline.logic";

export type ImportRun = Pick<
  OrchestrationV2Run,
  "id" | "status" | "modelSelection" | "userMessageId" | "contextHandoffId"
>;

type BoundaryRow =
  | {
      kind: "message";
      id: string;
      message: Pick<Extract<MessagesTimelineRow, { kind: "message" }>["message"], "id" | "role">;
    }
  | {
      kind: "event";
      id: string;
      projectedItem: {
        item:
          | Pick<
              Extract<OrchestrationV2TurnItem, { type: "handoff" }>,
              "type" | "runId" | "contextHandoffId" | "fromProviderThreadIds" | "status"
            >
          | Pick<Exclude<OrchestrationV2TurnItem, { type: "handoff" }>, "type">;
      };
    }
  | Pick<Exclude<MessagesTimelineRow, { kind: "message" | "event" }>, "kind" | "id">;

export function importBoundary(runs: readonly ImportRun[], rows: readonly BoundaryRow[]) {
  const first = runs.find((run) => run.status !== "rolled_back");
  if (!first) return { rowId: null, model: null, replace: false };

  // A native start can prepare imported context without emitting a handoff row.
  // Anchor to that run's prompt even if only a later page is currently loaded.
  const handoff =
    first.contextHandoffId &&
    rows.find(
      (row) =>
        row.kind === "event" &&
        row.projectedItem.item.type === "handoff" &&
        row.projectedItem.item.runId === first.id &&
        row.projectedItem.item.contextHandoffId === first.contextHandoffId &&
        row.projectedItem.item.fromProviderThreadIds.length === 0 &&
        row.projectedItem.item.status === "completed",
    );
  const anchor =
    handoff ||
    rows.find(
      (row) =>
        row.kind === "message" &&
        row.message.role === "user" &&
        row.message.id === first.userMessageId,
    );
  return anchor
    ? { rowId: anchor.id, model: first.modelSelection, replace: Boolean(handoff) }
    : null;
}
