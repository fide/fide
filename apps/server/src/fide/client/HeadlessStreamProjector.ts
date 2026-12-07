import * as DateTime from "effect/DateTime";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";

export type HeadlessOrchestrationEvent = Extract<
  OrchestrationV2ThreadStreamItem,
  { readonly kind: "event" }
>["event"];

export type HeadlessToolState = "pending" | "running" | "completed" | "error";

export interface HeadlessToolCall {
  readonly id: string;
  readonly name: string;
  readonly state: HeadlessToolState;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly errorText?: string | undefined;
}

export type HeadlessTurnItem =
  | { readonly kind: "text"; readonly id: string; readonly text: string }
  | { readonly kind: "tool_call"; readonly id: string; readonly toolCall: HeadlessToolCall };

export type HeadlessStreamEvent =
  | { readonly type: "run.started"; readonly threadId: string; readonly runId: string }
  | {
      readonly type: "text.delta";
      readonly threadId: string;
      readonly runId: string;
      readonly itemId: string;
      readonly delta: string;
    }
  | {
      readonly type: "tool.updated";
      readonly threadId: string;
      readonly runId: string;
      readonly itemId: string;
      readonly toolCall: HeadlessToolCall;
    }
  | { readonly type: "run.completed"; readonly threadId: string; readonly runId: string }
  | {
      readonly type: "run.failed";
      readonly threadId: string;
      readonly runId: string;
      readonly code: string;
      readonly message: string;
    }
  | { readonly type: "run.cancelled"; readonly threadId: string; readonly runId: string };

export interface HeadlessHistoryTurn {
  readonly runId: string;
  readonly userMessageId: string;
  readonly status: OrchestrationV2Run["status"];
  readonly requestedAt: string;
  readonly completedAt: string | null;
  readonly userText: string;
  readonly items: ReadonlyArray<HeadlessTurnItem>;
}

const mapToolStatus = (status: OrchestrationV2TurnItem["status"]): HeadlessToolState => {
  switch (status) {
    case "pending":
      return "pending";
    case "running":
      return "running";
    case "completed":
      return "completed";
    default:
      return "error";
  }
};

const projectTurnItemToToolCall = (item: OrchestrationV2TurnItem): HeadlessToolCall | null => {
  const state = mapToolStatus(item.status);
  switch (item.type) {
    case "dynamic_tool":
      return {
        id: item.id,
        name: item.toolName ?? "tool",
        state,
        input: item.input,
        ...(item.output === undefined ? {} : { output: item.output }),
        ...(state === "error" ? { errorText: "Tool call failed." } : {}),
      };
    case "command_execution":
      return {
        id: item.id,
        name: "command_execution",
        state: item.outputIndicatesFailure ? "error" : state,
        input: { command: item.input },
        ...(item.output === undefined ? {} : { output: item.output }),
        ...(item.outputIndicatesFailure || state === "error"
          ? {
              errorText:
                item.exitCode !== undefined ? `Exit code ${item.exitCode}` : "Command failed.",
            }
          : {}),
      };
    case "file_change":
      return {
        id: item.id,
        name: "file_change",
        state,
        input: { fileName: item.fileName },
        ...(item.additions !== undefined || item.deletions !== undefined
          ? { output: { additions: item.additions ?? 0, deletions: item.deletions ?? 0 } }
          : {}),
      };
    case "file_search":
      return {
        id: item.id,
        name: "file_search",
        state,
        input: { pattern: item.pattern ?? "" },
        ...(item.results === undefined ? {} : { output: item.results }),
      };
    case "web_search":
      return {
        id: item.id,
        name: "web_search",
        state,
        input: { patterns: item.patterns ?? [] },
        ...(item.results === undefined ? {} : { output: item.results }),
      };
    default:
      return null;
  }
};

export interface HeadlessProjectorResult {
  readonly events: ReadonlyArray<HeadlessStreamEvent>;
  readonly waitingDetected: boolean;
  readonly terminal: boolean;
}

/**
 * Stateful, protocol-agnostic projector from `OrchestrationV2Event` to clean incremental
 * text deltas, tool-call updates, and terminal run events for one `runId`.
 */
export const createHeadlessRunProjector = (threadId: string, runId: string) => {
  const emittedTextByItemId = new Map<string, string>();
  const lastToolSignatureByItemId = new Map<string, string>();
  let terminalEmitted = false;

  const processTurnItem = (item: OrchestrationV2TurnItem): ReadonlyArray<HeadlessStreamEvent> => {
    if (item.runId !== runId) return [];
    if (item.type === "assistant_message") {
      const prev = emittedTextByItemId.get(item.id) ?? "";
      const next = item.text;
      if (next === prev) return [];
      const delta = next.startsWith(prev) ? next.slice(prev.length) : next;
      emittedTextByItemId.set(item.id, next);
      if (delta === "") return [];
      return [{ type: "text.delta", threadId, runId, itemId: item.id, delta }];
    }
    const toolCall = projectTurnItemToToolCall(item);
    if (toolCall === null) return [];
    const signature = JSON.stringify(toolCall);
    if (lastToolSignatureByItemId.get(item.id) === signature) return [];
    lastToolSignatureByItemId.set(item.id, signature);
    return [{ type: "tool.updated", threadId, runId, itemId: item.id, toolCall }];
  };

  return {
    push(event: HeadlessOrchestrationEvent): HeadlessProjectorResult {
      if (terminalEmitted) {
        return { events: [], waitingDetected: false, terminal: true };
      }
      if (event.threadId !== threadId) {
        return { events: [], waitingDetected: false, terminal: false };
      }
      if (event.type === "turn-item.updated") {
        const events = processTurnItem(event.payload);
        const waitingDetected =
          event.payload.runId === runId &&
          (event.payload.type === "approval_request" ||
            event.payload.type === "user_input_request") &&
          (event.payload.status === "pending" || event.payload.status === "running");
        return { events, waitingDetected, terminal: false };
      }
      if (event.type === "runtime-request.updated") {
        const waitingDetected = event.runId === runId && event.payload.status === "pending";
        return { events: [], waitingDetected, terminal: false };
      }
      if (event.type === "run.updated" && event.payload.id === runId) {
        const status = event.payload.status;
        if (status === "waiting") {
          return { events: [], waitingDetected: true, terminal: false };
        }
        if (status === "completed") {
          terminalEmitted = true;
          return {
            events: [{ type: "run.completed", threadId, runId }],
            waitingDetected: false,
            terminal: true,
          };
        }
        if (status === "cancelled" || status === "interrupted" || status === "rolled_back") {
          terminalEmitted = true;
          return {
            events: [{ type: "run.cancelled", threadId, runId }],
            waitingDetected: false,
            terminal: true,
          };
        }
        if (status === "failed") {
          terminalEmitted = true;
          return {
            events: [
              {
                type: "run.failed",
                threadId,
                runId,
                code: "RUN_FAILED",
                message: "The agent run failed.",
              },
            ],
            waitingDetected: false,
            terminal: true,
          };
        }
      }
      return { events: [], waitingDetected: false, terminal: false };
    },
  };
};

const METADATA_HEADER_OPEN = "[client-context]\n";
const METADATA_HEADER_CLOSE = "\n[/client-context]\n\n";

/**
 * Formats bounded, sanitized caller metadata as a header on the user message.
 * Treated strictly as an agent hint, never a trust boundary.
 */
export const formatMetadataHeader = (
  metadata: Readonly<Record<string, unknown>> | undefined,
): string => {
  if (metadata === undefined) return "";
  const lines: string[] = [];
  let totalChars = 0;
  for (const [rawKey, rawValue] of Object.entries(metadata)) {
    if (lines.length >= 16) break;
    const key = rawKey.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64);
    if (key === "") continue;
    if (
      typeof rawValue !== "string" &&
      typeof rawValue !== "number" &&
      typeof rawValue !== "boolean"
    ) {
      continue;
    }
    const value = String(rawValue)
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 200);
    if (value === "") continue;
    const line = `${key}=${value}`;
    if (totalChars + line.length > 1024) break;
    lines.push(line);
    totalChars += line.length;
  }
  if (lines.length === 0) return "";
  return `${METADATA_HEADER_OPEN}${lines.join("\n")}${METADATA_HEADER_CLOSE}`;
};

/** The text the client sent, without the header `formatMetadataHeader` added for the agent. */
const stripMetadataHeader = (text: string): string => {
  if (!text.startsWith(METADATA_HEADER_OPEN)) return text;
  const close = text.indexOf(METADATA_HEADER_CLOSE, METADATA_HEADER_OPEN.length);
  return close === -1 ? text : text.slice(close + METADATA_HEADER_CLOSE.length);
};

/**
 * Builds ordered conversation history turns matching the exact item shapes emitted during streaming.
 */
export const buildHistoryTurns = (input: {
  readonly runs: ReadonlyArray<
    Pick<
      OrchestrationV2Run,
      "id" | "ordinal" | "userMessageId" | "status" | "requestedAt" | "completedAt"
    >
  >;
  readonly messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "id" | "text">>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): ReadonlyArray<HeadlessHistoryTurn> => {
  const messageById = new Map(input.messages.map((m) => [m.id, m]));
  const itemsByRun = new Map<string, OrchestrationV2TurnItem[]>();
  for (const item of input.turnItems) {
    if (item.runId === null) continue;
    const list = itemsByRun.get(item.runId) ?? [];
    list.push(item);
    itemsByRun.set(item.runId, list);
  }

  return input.runs
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .map((run) => {
      const runItems = (itemsByRun.get(run.id) ?? []).toSorted((a, b) => a.ordinal - b.ordinal);
      let userText = messageById.get(run.userMessageId)?.text ?? "";
      const items: HeadlessTurnItem[] = [];
      for (const item of runItems) {
        if (item.type === "user_message" && userText === "") {
          userText = item.text;
          continue;
        }
        if (item.type === "assistant_message") {
          const text = item.text || messageById.get(item.messageId)?.text || "";
          if (text !== "") {
            items.push({ kind: "text", id: item.id, text });
          }
          continue;
        }
        const toolCall = projectTurnItemToToolCall(item);
        if (toolCall !== null) {
          items.push({ kind: "tool_call", id: item.id, toolCall });
        }
      }
      return {
        runId: run.id,
        userMessageId: run.userMessageId,
        status: run.status,
        requestedAt: DateTime.formatIso(run.requestedAt),
        completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
        userText: stripMetadataHeader(userText),
        items,
      };
    });
};
