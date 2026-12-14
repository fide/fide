import type {
  FidePluginHook,
  FidePluginHookOnFailure,
  FidePluginMcpServerStatus,
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";

import {
  clip,
  describeServer,
  hookMatchesPayload,
  promptSubmitPayload,
  renderHookInput,
  type HookEventContext,
} from "./PluginHookEvents.ts";
import type { ProjectPluginHooks } from "./PluginRecord.ts";
import type { PluginHookToolCall, PluginHookToolResult } from "./PluginToolCatalog.ts";

// Gates a person's prompt on plugins' `prompt.submit` hooks (docs/plans/backlog/plugin-hooks.md,
// stage 2). It runs before `message.dispatch` takes the thread's intake lock, so a slow plugin
// holds up only the send it checks, never an interrupt or a later message on the thread.

export type MessageDispatchCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "message.dispatch" }
>;

/** One total deadline for all of a prompt's hooks, which run in parallel (Claude's default). */
export const PROMPT_GATE_DEADLINE = Duration.seconds(30);
/** Most context one plugin adds to a prompt. */
export const PROMPT_GATE_CONTEXT_LIMIT = 8_000;
/** Most context all plugins together add to a prompt. */
export const PROMPT_GATE_TOTAL_CONTEXT_LIMIT = 16_000;

/**
 * Fields of `message.dispatch` that mark work Fide or an agent sends on its own. A dispatch with
 * any of them is not a person's message, so it passes ungated: a broken hook must not stop
 * scheduled runs (nobody is there to see the notice), compaction, delegated-task completions, or
 * continuations. `steerFollowUpOfRunId` re-queues a message that was gated when it was first sent.
 */
export const UNGATED_DISPATCH_MARKERS = [
  "scheduledTaskId",
  "notification",
  "idleCompaction",
  "delegatedCompletion",
  "restartContinuationOfRunId",
  "usageLimitContinuationOfRunId",
  "manualContinuationOfRunId",
  "steerFollowUpOfRunId",
] as const satisfies ReadonlyArray<keyof MessageDispatchCommand>;

/**
 * Whether a prompt is a person's message, whatever its `dispatchMode`. Only the fields above
 * exclude a dispatch, so a field a later T3 sync adds is gated until it is listed there.
 */
export const isGatedPromptDispatch = (command: MessageDispatchCommand): boolean => {
  if (UNGATED_DISPATCH_MARKERS.some((field) => command[field] !== undefined)) return false;
  return command.createdBy === "user" || command.guestMessageId !== undefined;
};

export class PluginPromptRefusedError extends Schema.TaggedError<PluginPromptRefusedError>()(
  "PluginPromptRefusedError",
  {
    /** Shown to the sender as is: which plugin refused and why. */
    message: Schema.String,
  },
) {}

export interface PromptGateShape {
  /**
   * The command to dispatch: `command` with plugins' added context appended to its text, or
   * unchanged when none was added or the dispatch is not gated. Fails when a hook refuses.
   */
  readonly check: (
    command: MessageDispatchCommand,
  ) => Effect.Effect<MessageDispatchCommand, PluginPromptRefusedError>;
}

// The thread management layer must stay free of plugin services (their layers need the secret
// store and MCP connections), so the plugin layers install the gate here when they start.
let installed: PromptGateShape | undefined;

/** Installs `gate` until the surrounding scope closes. */
export const installPromptGate = (gate: PromptGateShape) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      installed = gate;
    }),
    () =>
      Effect.sync(() => {
        if (installed === gate) installed = undefined;
      }),
  );

/** The gate for prompts sent to this environment; lets everything through until one is installed. */
export class PluginPromptGate extends Context.Reference<PromptGateShape>(
  "t3/fide/plugins/PluginPromptGate",
  {
    defaultValue: () => ({
      check: (command) =>
        installed === undefined ? Effect.succeed(command) : installed.check(command),
    }),
  },
) {}

type GateResult =
  | { readonly kind: "pass" }
  | { readonly kind: "context"; readonly text: string }
  | { readonly kind: "refuse"; readonly reason: string }
  /** The hook could not answer: `detail` says why, for `onFailure` to act on. */
  | { readonly kind: "failed"; readonly detail: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads a hook tool's text like Claude reads a hook's stdout: JSON `{ decision: "block", reason }`
 * refuses, JSON `{ additionalContext }` or plain text adds context. Text that opens like JSON but
 * is not an object of those fields is malformed, not context.
 */
export const parseGateResult = (text: string): GateResult => {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "pass" };
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return { kind: "context", text: trimmed };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: "failed", detail: "its result looked like JSON but did not parse" };
  }
  if (!isRecord(parsed)) {
    return { kind: "failed", detail: "its result was JSON but not an object" };
  }
  const { decision, reason, additionalContext } = parsed;
  if (decision !== undefined && typeof decision !== "string") {
    return { kind: "failed", detail: "its result's decision was not a string" };
  }
  if (reason !== undefined && typeof reason !== "string") {
    return { kind: "failed", detail: "its result's reason was not a string" };
  }
  if (additionalContext !== undefined && typeof additionalContext !== "string") {
    return { kind: "failed", detail: "its result's additionalContext was not a string" };
  }
  if (decision === "block") {
    return { kind: "refuse", reason: reason?.trim() ?? "" };
  }
  const context = additionalContext?.trim() ?? "";
  return context === "" ? { kind: "pass" } : { kind: "context", text: context };
};

const CONTEXT_CUT = "\n[cut: plugin context is limited]";

const cutContext = (text: string, limit: number) =>
  text.length <= limit
    ? text
    : `${text.slice(0, Math.max(0, limit - CONTEXT_CUT.length))}${CONTEXT_CUT}`;

/** Keeps a plugin's text from closing its own label early or opening another. */
const escapeContextText = (text: string) => text.replaceAll(/<(?=\/?plugin-context\b)/gi, "&lt;");

/** The labelled blocks appended to a prompt, capped per plugin and in total. */
export const renderPluginContext = (
  entries: ReadonlyArray<{ readonly plugin: string; readonly text: string }>,
): string => {
  let remaining = PROMPT_GATE_TOTAL_CONTEXT_LIMIT;
  const blocks: string[] = [];
  for (const entry of entries) {
    if (remaining <= 0) break;
    const text = cutContext(entry.text, Math.min(PROMPT_GATE_CONTEXT_LIMIT, remaining));
    remaining -= text.length;
    blocks.push(
      `<plugin-context plugin=${JSON.stringify(entry.plugin)}>\n${escapeContextText(text)}\n</plugin-context>`,
    );
  }
  return blocks.join("\n");
};

export interface PromptGateNotice {
  readonly threadId: ThreadId;
  readonly runId: undefined;
  readonly key: string;
  readonly title: string;
  readonly message: string;
}

export interface PromptGateDeps {
  readonly hooksForProject: (
    projectId: ProjectId,
  ) => Effect.Effect<ReadonlyArray<ProjectPluginHooks>, { readonly message: string }>;
  readonly serverStatus: (plugin: string, server: string) => FidePluginMcpServerStatus | undefined;
  readonly callTool: (
    call: PluginHookToolCall,
  ) => Effect.Effect<PluginHookToolResult, { readonly message: string }>;
  readonly readThread: (threadId: ThreadId) => Effect.Effect<OrchestrationV2AppThread | null>;
  readonly readContext: (
    thread: OrchestrationV2AppThread,
  ) => Effect.Effect<HookEventContext | null>;
  /** Shows a notice in the thread; best effort. */
  readonly notify: (notice: PromptGateNotice) => Effect.Effect<void>;
  readonly timeout: Duration.Duration;
}

interface Refusal {
  readonly plugin: string;
  readonly reason: string;
}

export const makePromptGate = (deps: PromptGateDeps): PromptGateShape => {
  const announcedReviews = new Set<string>();

  const callHook = Effect.fn("PluginPromptGate.callHook")(function* (
    plugin: string,
    projectId: ProjectId,
    hook: FidePluginHook,
    input: Readonly<Record<string, unknown>>,
  ) {
    const unavailable = describeServer(deps.serverStatus(plugin, hook.server));
    if (unavailable !== undefined) {
      return {
        kind: "failed",
        detail: `server "${hook.server}" ${unavailable}`,
      } satisfies GateResult;
    }
    const outcome = yield* deps
      .callTool({ plugin, projectId, server: hook.server, tool: hook.tool, input })
      .pipe(Effect.timeoutOption(deps.timeout), Effect.result);
    if (outcome._tag === "Failure") {
      return { kind: "failed", detail: clip(outcome.failure.message) } satisfies GateResult;
    }
    if (Option.isNone(outcome.success)) {
      return {
        kind: "failed",
        detail: `it did not answer within ${Duration.toSeconds(deps.timeout)}s`,
      } satisfies GateResult;
    }
    if (outcome.success.value.isError) {
      return {
        kind: "failed",
        detail: `the tool reported an error: ${clip(outcome.success.value.text)}`,
      } satisfies GateResult;
    }
    const parsed = parseGateResult(outcome.success.value.text);
    return parsed.kind === "failed"
      ? ({ kind: "failed", detail: parsed.detail } satisfies GateResult)
      : parsed;
  });

  const check: PromptGateShape["check"] = Effect.fn("PluginPromptGate.check")(function* (command) {
    if (!isGatedPromptDispatch(command)) return command;
    const thread = yield* deps.readThread(command.threadId);
    if (thread === null) return command;
    const entries = yield* deps.hooksForProject(thread.projectId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("plugin hooks could not be read before a prompt", {
          problem: error.message,
        }).pipe(Effect.as([] as ReadonlyArray<ProjectPluginHooks>)),
      ),
    );
    if (!entries.some((entry) => entry.hooks.some((hook) => hook.event === "prompt.submit"))) {
      return command;
    }
    // The server ignores `text` for a guest's message and sends the guest's own words.
    const guest = command.guestMessageId !== undefined;
    const guestText = thread.guestShare?.messages.find(
      (message) => message.id === command.guestMessageId,
    )?.text;
    if (guest && guestText === undefined) return command;
    const context = yield* deps.readContext(thread);
    if (context === null) return command;
    const now = yield* DateTime.now;
    const payload = promptSubmitPayload({
      event: { id: command.commandId, occurredAt: now },
      thread,
      context,
      text: guest ? (guestText ?? "") : command.text,
      guest,
      modelSelection: command.modelSelection,
    });

    const runs: Array<
      Effect.Effect<{
        readonly plugin: string;
        readonly hook: FidePluginHook;
        readonly result: GateResult;
      }>
    > = [];
    for (const entry of entries) {
      const matching = entry.hooks.filter((hook) => hookMatchesPayload(hook, payload));
      if (matching.length === 0) continue;
      if (entry.pendingReview) {
        const announced = `${thread.id}\u0000${entry.plugin}\u0000${entry.fingerprint}`;
        if (!announcedReviews.has(announced)) {
          announcedReviews.add(announced);
          yield* deps.notify({
            threadId: thread.id,
            runId: undefined,
            key: `plugin-hooks-review:${entry.plugin}:${entry.fingerprint}`,
            title: `Review ${entry.plugin} hooks`,
            message: `Plugin "${entry.plugin}" has hooks you have not approved, so they did not run. Review them in Settings → Plugins, then approve.`,
          });
        }
        continue;
      }
      for (const hook of matching) {
        const rendered = renderHookInput(hook.input, payload);
        // A path with no value is not a failure; the hook has nothing to check.
        if (rendered.kind === "skip") continue;
        runs.push(
          callHook(entry.plugin, thread.projectId, hook, rendered.input).pipe(
            Effect.map((result) => ({ plugin: entry.plugin, hook, result })),
          ),
        );
      }
    }
    if (runs.length === 0) return command;

    const results = yield* Effect.all(runs, { concurrency: "unbounded" });
    const refusals: Refusal[] = [];
    const additions: Array<{ readonly plugin: string; readonly text: string }> = [];
    for (const { plugin, hook, result } of results) {
      if (result.kind === "refuse") {
        refusals.push({
          plugin,
          reason: result.reason === "" ? "it gave no reason" : result.reason,
        });
      } else if (result.kind === "context") {
        additions.push({ plugin, text: result.text });
      } else if (result.kind === "failed") {
        const onFailure: FidePluginHookOnFailure = hook.onFailure ?? "continue";
        const what = `its prompt.submit hook (${hook.tool} on ${hook.server})`;
        if (onFailure === "block") {
          refusals.push({
            plugin,
            reason: `it could not check this prompt (${result.detail}), and its prompt.submit hook blocks prompts when it cannot. Reconnect the plugin or sign in under Settings → Plugins, or turn the plugin off for this project, then send again.`,
          });
        } else {
          yield* Effect.logWarning("a plugin prompt.submit hook failed", {
            plugin,
            detail: result.detail,
          });
          yield* deps.notify({
            threadId: thread.id,
            runId: undefined,
            key: `plugin-prompt-gate:${plugin}:${command.commandId}`,
            title: `${plugin} could not check a prompt`,
            message: `Plugin "${plugin}" could not run ${what}: ${result.detail}. The prompt was sent without its check.`,
          });
        }
      }
    }
    if (refusals.length > 0) {
      return yield* new PluginPromptRefusedError({
        message:
          refusals.length === 1
            ? `Plugin "${refusals[0]!.plugin}" refused this prompt: ${refusals[0]!.reason}`
            : `Plugins refused this prompt:\n${refusals
                .map((refusal) => `- "${refusal.plugin}": ${refusal.reason}`)
                .join("\n")}`,
      });
    }
    if (additions.length === 0) return command;
    if (guest) {
      // The server sends the guest's own words, so there is no text to append to.
      yield* deps.notify({
        threadId: thread.id,
        runId: undefined,
        key: `plugin-prompt-gate-guest:${command.commandId}`,
        title: "Plugin context not added",
        message: `${[...new Set(additions.map((entry) => `"${entry.plugin}"`))].join(", ")} returned context for a guest's message, which Fide cannot add to one. The message was sent without it.`,
      });
      return command;
    }
    // A slash command is parsed by the provider, so added text would change what it does.
    if (command.text.trimStart().startsWith("/")) return command;
    return { ...command, text: `${command.text}\n\n${renderPluginContext(additions)}` };
  });

  return { check };
};
