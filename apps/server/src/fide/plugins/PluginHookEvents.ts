import {
  FIDE_PLUGIN_HOOK_TURN_STATUSES,
  FidePluginHookPayloadSchemas,
  isCompactionCommandMessage,
  isDelegatedAppThread,
  type FidePluginHook,
  type FidePluginHookEvent,
  type FidePluginHookSummary,
  type FidePluginHookPayload,
  type FidePluginHookTurnStatus,
  type FidePluginMcpServerStatus,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type ThreadPullRequestLink,
  type ThreadPullRequestSnapshot,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

// Event payloads and `${path}` templates for plugin hooks (docs/plans/backlog/plugin-hooks.md).
// Everything here is pure: dispatch, enablement, and timeouts live in the caller.

/** Longest reply text a payload carries; hook payloads leave the environment. */
export const HOOK_REPLY_TEXT_LIMIT = 32_000;
/** Longest prompt text a `prompt.submit` payload carries. */
export const HOOK_PROMPT_TEXT_LIMIT = 32_000;

type JsonSchemaNode = {
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>;
  readonly additionalProperties?: JsonSchemaNode | boolean;
  readonly items?: JsonSchemaNode;
  readonly anyOf?: ReadonlyArray<JsonSchemaNode>;
};

const jsonSchemas = new Map<FidePluginHookEvent, JsonSchemaNode & Record<string, Schema.Json>>();

/** The JSON Schema of an event's payload, the published contract for hook authors. */
export function pluginHookPayloadJsonSchema(
  event: FidePluginHookEvent,
): JsonSchemaNode & Record<string, Schema.Json> {
  const cached = jsonSchemas.get(event);
  if (cached !== undefined) return cached;
  const document = Schema.toJsonSchemaDocument(FidePluginHookPayloadSchemas[event]);
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: `Fide plugin hook payload: ${event}`,
    ...document.schema,
  } as JsonSchemaNode & Record<string, Schema.Json>;
  jsonSchemas.set(event, schema);
  return schema;
}

const NOTICE_DETAIL_LIMIT = 500;

/** Cuts a problem's detail to what fits in a notice. */
export const clip = (text: string) =>
  text.length <= NOTICE_DETAIL_LIMIT ? text : `${text.slice(0, NOTICE_DETAIL_LIMIT)}…`;

/** Why a hook's server cannot be called now, or undefined when it is connected. */
export const describeServer = (status: FidePluginMcpServerStatus | undefined) => {
  if (status === undefined) return "is not connected";
  switch (status.status) {
    case "connected":
      return undefined;
    case "needs-auth":
      return `needs sign-in (${clip(status.problem)}); sign in under Settings → Plugins`;
    case "failed":
      return `failed to connect (${clip(status.problem)})`;
    case "connecting":
      return "is still connecting";
    case "off":
      return "is off";
  }
};

/** A `${path}` placeholder; `path` is `event` (the whole payload) or dotted fields of it. */
const placeholder = /\$\{([^}]*)\}/g;
const wholePlaceholder = /^\$\{([^}]*)\}$/;
const pathFormat = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/;
const indexFormat = /^(?:0|[1-9]\d*)$/;

const pathResolves = (node: JsonSchemaNode, segments: ReadonlyArray<string>): boolean => {
  const [segment, ...rest] = segments;
  if (segment === undefined) return true;
  // A nullable field is an `anyOf` with a `null` branch; the path follows the other branches.
  if (node.anyOf !== undefined) return node.anyOf.some((branch) => pathResolves(branch, segments));
  if (node.properties !== undefined) {
    return Object.hasOwn(node.properties, segment)
      ? pathResolves(node.properties[segment]!, rest)
      : false;
  }
  if (typeof node.additionalProperties === "object") {
    return pathResolves(node.additionalProperties, rest);
  }
  if (node.items !== undefined) {
    return indexFormat.test(segment) && pathResolves(node.items, rest);
  }
  return false;
};

/** Why `path` cannot name a value in `event`'s payload, or undefined when it can. */
export function hookPathProblem(event: FidePluginHookEvent, path: string): string | undefined {
  if (!pathFormat.test(path)) {
    return `\${${path}} is not a path; write field names joined by dots, such as \${reply.text}, or \${event} for the whole payload`;
  }
  if (path === "event") return undefined;
  if (pathResolves(pluginHookPayloadJsonSchema(event), path.split("."))) return undefined;
  return `\${${path}} is not in the ${event} payload; see its published schema for the fields (array items are indexed, as in \${issues.linear.0.key})`;
}

/** The first problem with a hook's `input` template for `event`, or undefined when it is sound. */
export function hookInputProblem(event: FidePluginHookEvent, input: unknown): string | undefined {
  const check = (value: unknown, where: string): string | undefined => {
    if (typeof value === "string") {
      if (value.replaceAll(placeholder, "").includes("${")) {
        return `${where} has an unterminated \${; close it with } or remove it`;
      }
      for (const match of value.matchAll(placeholder)) {
        const problem = hookPathProblem(event, match[1]!);
        if (problem !== undefined) return `${where}: ${problem}`;
      }
      return undefined;
    }
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        const problem = check(item, `${where}[${index}]`);
        if (problem !== undefined) return problem;
      }
      return undefined;
    }
    if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        const problem = check(item, `${where}.${key}`);
        if (problem !== undefined) return problem;
      }
    }
    return undefined;
  };
  return check(input, "input");
}

/** The payload paths a hook's `input` template reads, sorted and unique; `event` is the whole payload. */
export function hookPayloadPaths(input: unknown): ReadonlyArray<string> {
  const paths = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      for (const match of value.matchAll(placeholder)) paths.add(match[1]!);
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (typeof value === "object" && value !== null) {
      Object.values(value).forEach(visit);
    }
  };
  visit(input);
  return [...paths].toSorted();
}

/**
 * A hook as reviewed and fingerprinted: its destination and the event fields it sends. Defaults
 * are written out, so stating one in the manifest does not count as a change.
 */
export function summarizeHook(hook: FidePluginHook): FidePluginHookSummary {
  const base = {
    event: hook.event,
    server: hook.server,
    tool: hook.tool,
    payloadFields: hookPayloadPaths(hook.input),
  };
  if (hook.event === "turn.completed") {
    return {
      ...base,
      statuses: [...new Set(hook.statuses ?? (["completed"] as const))].toSorted(),
      includeSubagents: hook.includeSubagents === true,
    };
  }
  if (hook.event === "prompt.submit") {
    return {
      ...base,
      onFailure: hook.onFailure ?? "continue",
    };
  }
  return base;
}

export type HookInputRender =
  | { readonly kind: "input"; readonly input: Readonly<Record<string, Schema.Json>> }
  /** A referenced path had no value, so the hook does not run; this is not a failure. */
  | { readonly kind: "skip"; readonly path: string };

const resolvePath = (payload: unknown, path: string): unknown => {
  if (path === "event") return payload;
  let current = payload;
  for (const segment of path.split(".")) {
    if (Array.isArray(current)) {
      current = indexFormat.test(segment) ? current[Number(segment)] : undefined;
    } else if (typeof current === "object" && current !== null && Object.hasOwn(current, segment)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
};

/**
 * Resolves a hook's `input` template against an event payload. A string that is exactly one
 * placeholder becomes the value it names (any JSON, such as the whole payload for `${event}`);
 * inside longer text a value is inserted as text, JSON-encoded unless it is a string. A
 * placeholder that resolves to `undefined` or `null` skips the hook.
 */
export function renderHookInput(
  input: Readonly<Record<string, Schema.Json>>,
  payload: FidePluginHookPayload,
): HookInputRender {
  let missing: string | undefined;
  const take = (path: string): unknown => {
    const value = resolvePath(payload, path);
    if (value === undefined || value === null) missing ??= path;
    return value;
  };
  const render = (value: Schema.Json): Schema.Json => {
    if (typeof value === "string") {
      const whole = wholePlaceholder.exec(value);
      if (whole !== null) return (take(whole[1]!) ?? null) as Schema.Json;
      return value.replaceAll(placeholder, (_, path: string) => {
        const resolved = take(path);
        return typeof resolved === "string" ? resolved : JSON.stringify(resolved);
      });
    }
    if (Array.isArray(value)) return value.map(render);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, render(item)]));
    }
    return value;
  };
  const rendered = render(input) as Record<string, Schema.Json>;
  return missing === undefined
    ? { kind: "input", input: rendered }
    : { kind: "skip", path: missing };
}

/** Whether `hook` runs for `payload`: same event, and for `turn.completed` the hook's filters. */
export function hookMatchesPayload(hook: FidePluginHook, payload: FidePluginHookPayload): boolean {
  if (hook.event !== payload.type) return false;
  if (payload.type !== "turn.completed") return true;
  const statuses: ReadonlyArray<FidePluginHookTurnStatus> = hook.statuses ?? ["completed"];
  return (
    statuses.includes(payload.turn.status) &&
    (hook.includeSubagents === true || !payload.thread.isSubagent)
  );
}

/** What the builders need beyond the orchestration event; resolved by the caller. */
export interface HookEventContext {
  readonly project: { readonly id: string; readonly title: string };
  /** The provider driver of the thread's provider instance, or null when it cannot be resolved. */
  readonly driver: string | null;
}

interface HookEventStamp {
  readonly id: string;
  readonly occurredAt: DateTime.Utc;
}

const isoOrNull = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.formatIso(value);

const baseFields = (
  event: HookEventStamp,
  thread: OrchestrationV2AppThread,
  context: HookEventContext,
  modelSelection: OrchestrationV2AppThread["modelSelection"],
) => {
  const issues: Record<
    string,
    Array<FidePluginHookPayload<"thread.created">["issues"][string][number]>
  > = {};
  for (const link of thread.issues ?? []) {
    (issues[link.tracker] ??= []).push({
      tracker: link.tracker,
      host: link.host,
      scope: link.scope,
      key: link.key,
      displayKey: link.displayKey,
      title: link.title,
      url: link.url,
    });
  }
  return {
    eventId: event.id,
    occurredAt: DateTime.formatIso(event.occurredAt),
    thread: {
      id: thread.id,
      title: thread.title,
      parentThreadId: thread.lineage.parentThreadId,
      isSubagent: isDelegatedAppThread(thread),
      branch: thread.branch,
    },
    project: { id: context.project.id, title: context.project.title },
    provider: {
      driver: context.driver,
      instanceId: modelSelection.instanceId,
      model: modelSelection.model,
    },
    issues,
    pullRequests: visibleThreadPullRequests(thread.pullRequests ?? []).map((link) => ({
      url: link.url,
      repository: link.repository,
      number: link.number,
      state: link.snapshot?.state ?? null,
    })),
  };
};

const clipText = (text: string, limit: number) => {
  if (text.length <= limit) return { text, truncated: false };
  const end = splitsSurrogatePair(text, limit) ? limit - 1 : limit;
  return { text: text.slice(0, end), truncated: true };
};

const replyOf = (text: string | null) =>
  text === null ? { text, truncated: false } : clipText(text, HOOK_REPLY_TEXT_LIMIT);

const isHookTurnStatus = (status: string): status is FidePluginHookTurnStatus =>
  (FIDE_PLUGIN_HOOK_TURN_STATUSES as ReadonlyArray<string>).includes(status);

/**
 * The payload for a `run.updated` event, or undefined when the run fires no hook: it is not in a
 * terminal status, or it is a compaction. Whether this update is the first to reach that status is
 * the caller's to decide. `userMessage` only identifies a compaction; its text never leaves here.
 */
export function turnCompletedPayload(input: {
  readonly event: HookEventStamp;
  readonly run: OrchestrationV2Run;
  readonly thread: OrchestrationV2AppThread;
  readonly userMessage: Pick<OrchestrationV2ConversationMessage, "role" | "text" | "attachments">;
  readonly context: HookEventContext;
  /** The agent's last message of the turn, or null when it sent none. */
  readonly finalReplyText: string | null;
}): FidePluginHookPayload<"turn.completed"> | undefined {
  const { run } = input;
  if (!isHookTurnStatus(run.status)) return undefined;
  if (isCompactionCommandMessage(input.userMessage)) return undefined;
  return {
    type: "turn.completed",
    ...baseFields(input.event, input.thread, input.context, run.modelSelection),
    turn: { id: run.id, status: run.status, completedAt: isoOrNull(run.completedAt) },
    reply: replyOf(input.finalReplyText),
  };
}

/** The payload for a `thread.created` event, whose payload is the new thread. */
export function threadCreatedPayload(input: {
  readonly event: HookEventStamp;
  readonly thread: OrchestrationV2AppThread;
  readonly context: HookEventContext;
}): FidePluginHookPayload<"thread.created"> {
  return {
    type: "thread.created",
    ...baseFields(input.event, input.thread, input.context, input.thread.modelSelection),
  };
}

/** The payload for a `thread.settled` event, whose payload is the settled thread. */
export function threadSettledPayload(input: {
  readonly event: HookEventStamp;
  readonly thread: OrchestrationV2AppThread;
  readonly context: HookEventContext;
  /** The reply of the thread's latest completed turn, or null when there is none. */
  readonly finalReplyText: string | null;
}): FidePluginHookPayload<"thread.settled"> {
  return {
    type: "thread.settled",
    ...baseFields(input.event, input.thread, input.context, input.thread.modelSelection),
    settledAt: isoOrNull(input.thread.settledAt),
    reply: replyOf(input.finalReplyText),
  };
}

export interface PullRequestStateChange {
  readonly link: ThreadPullRequestLink;
  readonly snapshot: ThreadPullRequestSnapshot;
  /** Null when no state was known for this pull request before. */
  readonly previousState: ThreadPullRequestSnapshot["state"] | null;
}

const pullRequestKey = (link: Pick<ThreadPullRequestLink, "host" | "repository" | "number">) =>
  `${link.host}\u0000${link.repository}\u0000${link.number}`;

/**
 * The pull requests whose state differs between a thread's links before and after an event. A sync
 * that finds the same state is not a change, and a pull request with no snapshot has no state yet.
 * A pull request first seen with a state counts as a change from `previousState: null`.
 */
export function pullRequestStateChanges(
  before: ReadonlyArray<ThreadPullRequestLink>,
  after: ReadonlyArray<ThreadPullRequestLink>,
): ReadonlyArray<PullRequestStateChange> {
  const previous = new Map(
    visibleThreadPullRequests(before).map((link) => [pullRequestKey(link), link] as const),
  );
  const changes: PullRequestStateChange[] = [];
  for (const link of visibleThreadPullRequests(after)) {
    if (link.snapshot === null) continue;
    const previousState = previous.get(pullRequestKey(link))?.snapshot?.state ?? null;
    if (previousState !== link.snapshot.state) {
      changes.push({ link, snapshot: link.snapshot, previousState });
    }
  }
  return changes;
}

/** The payload for one state change found by `pullRequestStateChanges`; `thread` is the thread after it. */
export function pullRequestChangedPayload(input: {
  readonly event: HookEventStamp;
  readonly thread: OrchestrationV2AppThread;
  readonly context: HookEventContext;
  readonly change: PullRequestStateChange;
}): FidePluginHookPayload<"pull-request.changed"> {
  const { link, snapshot, previousState } = input.change;
  return {
    type: "pull-request.changed",
    ...baseFields(input.event, input.thread, input.context, input.thread.modelSelection),
    pullRequest: {
      url: link.url,
      repository: link.repository,
      number: link.number,
      title: snapshot.title,
      state: snapshot.state,
      previousState,
      isDraft: snapshot.isDraft,
    },
  };
}

/**
 * The payload for a prompt about to be dispatched on `thread`. Unlike the other events it is
 * built before anything is committed, so it has no orchestration event: `eventId` is the
 * command's id, which stays the same when a client retries the send.
 */
export function promptSubmitPayload(input: {
  readonly event: HookEventStamp;
  readonly thread: OrchestrationV2AppThread;
  readonly context: HookEventContext;
  readonly text: string;
  readonly guest: boolean;
  /** The provider the prompt will run on when it names one other than the thread's. */
  readonly modelSelection?: OrchestrationV2AppThread["modelSelection"] | undefined;
}): FidePluginHookPayload<"prompt.submit"> {
  return {
    type: "prompt.submit",
    ...baseFields(
      input.event,
      input.thread,
      input.context,
      input.modelSelection ?? input.thread.modelSelection,
    ),
    prompt: clipText(input.text, HOOK_PROMPT_TEXT_LIMIT),
    guest: input.guest,
  };
}
