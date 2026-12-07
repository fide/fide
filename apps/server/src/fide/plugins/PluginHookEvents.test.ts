import { assert, describe, it } from "@effect/vitest";
import {
  FIDE_PLUGIN_HOOK_EVENTS,
  FidePluginHookPayloadSchemas,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type FidePluginHook,
  type FidePluginHookEvent,
  type FidePluginHookPayload,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type ThreadIssueLink,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  HOOK_REPLY_TEXT_LIMIT,
  hookInputProblem,
  hookMatchesPayload,
  hookPathProblem,
  HOOK_PROMPT_TEXT_LIMIT,
  pluginHookPayloadJsonSchema,
  promptSubmitPayload,
  pullRequestChangedPayload,
  pullRequestStateChanges,
  renderHookInput,
  summarizeHook,
  threadCreatedPayload,
  threadSettledPayload,
  turnCompletedPayload,
} from "./PluginHookEvents.ts";

const at = DateTime.makeUnsafe("2026-03-01T10:00:00.000Z");
const stamp = { id: "event:1", occurredAt: at };
const context = (driver: string | null) => ({
  project: { id: "project:1", title: "Fide" },
  driver,
});

const linearIssue = {
  tracker: "linear",
  host: "linear.app",
  scope: "ENG",
  key: "ENG-12",
  projectId: ProjectId.make("project:1"),
  url: "https://linear.app/fide/issue/ENG-12",
  source: "agent",
  linkedAt: "2026-03-01T09:00:00.000Z",
  displayKey: "ENG-12",
  title: "Fix the thing",
} as unknown as ThreadIssueLink;
const githubIssue = {
  ...linearIssue,
  tracker: "github",
  host: "github.com",
  scope: "fide/fide",
  key: "7",
  url: "https://github.com/fide/fide/issues/7",
  displayKey: "#7",
  title: "Another",
} as unknown as ThreadIssueLink;

const pullRequestLink = (
  number: number,
  state: "open" | "closed" | "merged" | null,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink => ({
  host: "github.com",
  repository: "fide/fide",
  number,
  url: `https://github.com/fide/fide/pull/${number}`,
  source: "agent",
  linkedAt: "2026-03-01T09:00:00.000Z",
  snapshot:
    state === null
      ? null
      : {
          state,
          title: `PR ${number}`,
          headBranch: "feature" as never,
          baseBranch: "main" as never,
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-03-01T09:30:00.000Z",
        },
  stack: null,
  ...overrides,
});

const thread = (
  instance: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread => {
  const threadId = ThreadId.make("thread:1");
  const instanceId = ProviderInstanceId.make(instance);
  return {
    id: threadId,
    projectId: ProjectId.make("project:1"),
    title: "Fix the thing",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: `${instance}-model` },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feature" as never,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: DateTime.makeUnsafe("2026-03-01T11:00:00.000Z"),
    lastVisitedAt: null,
    ...overrides,
  } as OrchestrationV2AppThread;
};

const run = (
  instance: string,
  status: OrchestrationV2Run["status"] = "completed",
): OrchestrationV2Run => {
  const instanceId = ProviderInstanceId.make(instance);
  return {
    id: RunId.make("run:1"),
    threadId: ThreadId.make("thread:1"),
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: `${instance}-model` },
    providerThreadId: null,
    userMessageId: MessageId.make("message:1"),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: at,
    startedAt: at,
    completedAt: DateTime.makeUnsafe("2026-03-01T10:05:00.000Z"),
    checkpointId: null,
    contextHandoffId: null,
  } as OrchestrationV2Run;
};

const prompt = { role: "user", text: "Please fix ENG-12", attachments: [] } as const;

const turn = (
  instance: string,
  options: {
    readonly driver?: string | null;
    readonly status?: OrchestrationV2Run["status"];
    readonly thread?: OrchestrationV2AppThread;
    readonly userMessage?: { role: "user"; text: string; attachments: [] };
    readonly reply?: string | null;
  } = {},
) =>
  turnCompletedPayload({
    event: stamp,
    run: run(instance, options.status),
    thread: options.thread ?? thread(instance, { issues: [linearIssue] }),
    userMessage: options.userMessage ?? prompt,
    context: context(options.driver === undefined ? instance : options.driver),
    finalReplyText: options.reply === undefined ? "All done." : options.reply,
  });

const asHook = (event: FidePluginHookEvent, overrides: Partial<FidePluginHook> = {}) =>
  ({ event, server: "linear", tool: "save_comment", input: {}, ...overrides }) as FidePluginHook;

const payloads = (instance: string): ReadonlyArray<FidePluginHookPayload> => {
  const t = thread(instance, {
    issues: [linearIssue],
    pullRequests: [pullRequestLink(5, "open")],
  });
  return [
    turn(instance, { thread: t })!,
    threadCreatedPayload({ event: stamp, thread: t, context: context(instance) }),
    threadSettledPayload({
      event: stamp,
      thread: t,
      context: context(instance),
      finalReplyText: "Merged.",
    }),
    pullRequestChangedPayload({
      event: stamp,
      thread: t,
      context: context(instance),
      change: pullRequestStateChanges([], [pullRequestLink(5, "open")])[0]!,
    }),
    promptSubmitPayload({
      event: stamp,
      thread: t,
      context: context(instance),
      text: "Ship it",
      guest: false,
    }),
  ];
};

const decodePayload = {
  "turn.completed": Schema.decodeUnknownSync(FidePluginHookPayloadSchemas["turn.completed"]),
  "thread.created": Schema.decodeUnknownSync(FidePluginHookPayloadSchemas["thread.created"]),
  "thread.settled": Schema.decodeUnknownSync(FidePluginHookPayloadSchemas["thread.settled"]),
  "pull-request.changed": Schema.decodeUnknownSync(
    FidePluginHookPayloadSchemas["pull-request.changed"],
  ),
  "prompt.submit": Schema.decodeUnknownSync(FidePluginHookPayloadSchemas["prompt.submit"]),
} satisfies Record<FidePluginHookEvent, unknown>;

describe("payload schemas", () => {
  it("decode every payload the builders produce", () => {
    for (const payload of payloads("claude")) {
      decodePayload[payload.type](payload, { onExcessProperty: "error" });
    }
  });

  it("publish a JSON Schema per event", () => {
    for (const event of FIDE_PLUGIN_HOOK_EVENTS) {
      const schema = pluginHookPayloadJsonSchema(event);
      assert.strictEqual(schema.title, `Fide plugin hook payload: ${event}`);
      assert.deepStrictEqual((schema.properties as { type: { enum: string[] } }).type.enum, [
        event,
      ]);
    }
  });

  it("carry no message text from users or guests, except prompt.submit's prompt", () => {
    for (const event of FIDE_PLUGIN_HOOK_EVENTS) {
      const fields = Object.keys(
        (pluginHookPayloadJsonSchema(event).properties ?? {}) as Record<string, unknown>,
      );
      assert.notInclude(fields, "messages");
      assert.notInclude(fields, "userMessage");
      assert.strictEqual(fields.includes("prompt"), event === "prompt.submit");
    }
  });
});

describe("path checks", () => {
  it("accept fields of the event's own payload only", () => {
    assert.isUndefined(hookPathProblem("turn.completed", "event"));
    assert.isUndefined(hookPathProblem("turn.completed", "reply.text"));
    assert.isUndefined(hookPathProblem("turn.completed", "turn.status"));
    assert.isUndefined(hookPathProblem("turn.completed", "issues.linear.0.key"));
    assert.isUndefined(hookPathProblem("turn.completed", "pullRequests.0.state"));
    assert.isUndefined(hookPathProblem("pull-request.changed", "pullRequest.previousState"));
    assert.isUndefined(hookPathProblem("thread.settled", "settledAt"));
    assert.isUndefined(hookPathProblem("thread.created", "provider.driver"));
    assert.include(
      hookPathProblem("thread.created", "reply.text") ?? "",
      "not in the thread.created payload",
    );
    assert.include(
      hookPathProblem("thread.settled", "turn.status") ?? "",
      "not in the thread.settled payload",
    );
    assert.include(
      hookPathProblem("turn.completed", "pullRequest.url") ?? "",
      "not in the turn.completed payload",
    );
  });

  it("reject paths through scalars, non-indices on arrays, and inherited names", () => {
    for (const path of [
      "reply.text.length",
      "issues.linear.first.key",
      "issues.linear.-1.key",
      "issues.linear.01.key",
      "thread.constructor",
      "event.thread",
      "thread..id",
    ]) {
      assert.isDefined(hookPathProblem("turn.completed", path), path);
    }
  });

  it("find the first bad placeholder in a nested template", () => {
    assert.isUndefined(
      hookInputProblem("thread.settled", { a: ["${thread.id}", { b: "x ${reply.text} y" }], c: 1 }),
    );
    assert.include(
      hookInputProblem("thread.settled", { a: ["${thread.id}", { b: "${nope}" }] }) ?? "",
      "input.a[1].b:",
    );
  });
});

describe("renderHookInput", () => {
  const payload = turn("claude")!;

  it("resolves whole placeholders to values and mixed text to strings", () => {
    const rendered = renderHookInput(
      {
        issue: "${issues.linear.0.key}",
        body: "Done on ${thread.title}: ${reply.text}",
        all: "${event}",
        nested: { ids: ["${thread.id}", 7, true, null], flag: "${thread.isSubagent}" },
        encoded: "subagent=${thread.isSubagent} labels=${issues.linear.0}",
        plain: "no placeholders",
      },
      payload,
    );
    assert.strictEqual(rendered.kind, "input");
    if (rendered.kind !== "input") return;
    assert.strictEqual(rendered.input.issue, "ENG-12");
    assert.strictEqual(rendered.input.body, "Done on Fix the thing: All done.");
    assert.deepStrictEqual(rendered.input.all, JSON.parse(JSON.stringify(payload)));
    assert.deepStrictEqual(rendered.input.nested, {
      ids: ["thread:1", 7, true, null],
      flag: false,
    });
    assert.strictEqual(
      rendered.input.encoded,
      `subagent=false labels=${JSON.stringify(payload.issues.linear![0])}`,
    );
    assert.strictEqual(rendered.input.plain, "no placeholders");
  });

  it("skips, not fails, a hook whose placeholder resolves to nothing", () => {
    const noLinear = turn("claude", { thread: thread("claude", { issues: [githubIssue] }) })!;
    assert.deepStrictEqual(
      renderHookInput({ issue: "${issues.linear.0.key}", body: "${reply.text}" }, noLinear),
      { kind: "skip", path: "issues.linear.0.key" },
    );
    const noIssues = turn("claude", { thread: thread("claude") })!;
    assert.deepStrictEqual(
      renderHookInput({ body: "see ${issues.linear.0.displayKey}" }, noIssues),
      { kind: "skip", path: "issues.linear.0.displayKey" },
    );
  });

  it("skips on a null value, in whole or in mixed text", () => {
    const silent = turn("claude", { reply: null })!;
    assert.deepStrictEqual(renderHookInput({ text: "${reply.text}" }, silent), {
      kind: "skip",
      path: "reply.text",
    });
    assert.deepStrictEqual(renderHookInput({ text: "Reply: ${reply.text}" }, silent), {
      kind: "skip",
      path: "reply.text",
    });
  });

  it("does not resolve inherited properties", () => {
    assert.deepStrictEqual(renderHookInput({ x: "${thread.constructor}" }, payload), {
      kind: "skip",
      path: "thread.constructor",
    });
  });
});

describe("turn.completed payload", () => {
  it("is the same shape for Claude, Codex, and ACP threads", () => {
    const claude = turn("claude")!;
    const codex = turn("codex")!;
    const acp = turn("cursor-acp", { driver: "cursor" })!;
    const normalize = (payload: FidePluginHookPayload) => ({
      ...payload,
      provider: { driver: "driver", instanceId: "instance", model: "model" },
    });
    assert.deepStrictEqual(normalize(codex), normalize(claude));
    assert.deepStrictEqual(normalize(acp), normalize(claude));
    assert.deepStrictEqual(Object.keys(codex), Object.keys(claude));
    assert.deepStrictEqual(Object.keys(acp.provider), Object.keys(claude.provider));
    assert.deepStrictEqual(claude.provider, {
      driver: "claude",
      instanceId: "claude",
      model: "claude-model",
    });
    assert.deepStrictEqual(acp.provider, {
      driver: "cursor",
      instanceId: "cursor-acp",
      model: "cursor-acp-model",
    });
  });

  it("carries the thread, project, outcome, reply, issues, and pull requests", () => {
    const withPullRequest = thread("claude", {
      issues: [linearIssue, githubIssue],
      pullRequests: [
        pullRequestLink(5, "merged"),
        pullRequestLink(6, null),
        pullRequestLink(7, "open", { source: "stack-dismissed" }),
      ],
    });
    assert.deepStrictEqual(turn("claude", { thread: withPullRequest }), {
      type: "turn.completed",
      eventId: "event:1",
      occurredAt: "2026-03-01T10:00:00.000Z",
      thread: {
        id: "thread:1",
        title: "Fix the thing",
        parentThreadId: null,
        isSubagent: false,
        branch: "feature",
      },
      project: { id: "project:1", title: "Fide" },
      provider: { driver: "claude", instanceId: "claude", model: "claude-model" },
      issues: {
        linear: [
          {
            tracker: "linear",
            host: "linear.app",
            scope: "ENG",
            key: "ENG-12",
            displayKey: "ENG-12",
            title: "Fix the thing",
            url: "https://linear.app/fide/issue/ENG-12",
          },
        ],
        github: [
          {
            tracker: "github",
            host: "github.com",
            scope: "fide/fide",
            key: "7",
            displayKey: "#7",
            title: "Another",
            url: "https://github.com/fide/fide/issues/7",
          },
        ],
      },
      pullRequests: [
        {
          url: "https://github.com/fide/fide/pull/5",
          repository: "fide/fide",
          number: 5,
          state: "merged",
        },
        {
          url: "https://github.com/fide/fide/pull/6",
          repository: "fide/fide",
          number: 6,
          state: null,
        },
      ],
      turn: { id: "run:1", status: "completed", completedAt: "2026-03-01T10:05:00.000Z" },
      reply: { text: "All done.", truncated: false },
    });
  });

  it("never carries the prompt, including a guest's", () => {
    const secret = "guest asked: my password is hunter2";
    const payload = turn("codex", {
      userMessage: { role: "user", text: secret, attachments: [] },
    })!;
    assert.notInclude(JSON.stringify(payload), "hunter2");
    assert.notInclude(JSON.stringify(payload), "guest asked");
  });

  it("fires for each terminal status and no other", () => {
    for (const status of ["completed", "failed", "interrupted", "cancelled"] as const) {
      assert.strictEqual(turn("claude", { status })?.turn.status, status);
    }
    for (const status of [
      "preparing",
      "queued",
      "starting",
      "running",
      "waiting",
      "rolled_back",
    ] as const) {
      assert.isUndefined(turn("claude", { status }), status);
    }
  });

  it("never fires for a compaction", () => {
    for (const text of ["/compact", "  /Compact  "]) {
      assert.isUndefined(
        turn("claude", { userMessage: { role: "user", text, attachments: [] } }),
        text,
      );
    }
    assert.isDefined(
      turn("claude", { userMessage: { role: "user", text: "/compact the logs", attachments: [] } }),
    );
  });

  it("marks subagent threads", () => {
    const subagent = thread("claude", {
      lineage: {
        parentThreadId: ThreadId.make("thread:parent"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("thread:parent"),
      },
    });
    const payload = turn("claude", { thread: subagent })!;
    assert.isTrue(payload.thread.isSubagent);
    assert.strictEqual(payload.thread.parentThreadId, "thread:parent");
    assert.isFalse(turn("claude")!.thread.isSubagent);
    const fork = thread("claude", {
      lineage: {
        parentThreadId: ThreadId.make("thread:parent"),
        relationshipToParent: "fork",
        rootThreadId: ThreadId.make("thread:parent"),
      },
    });
    assert.isFalse(turn("claude", { thread: fork })!.thread.isSubagent);
  });

  it("cuts a long reply at the limit without splitting a surrogate pair", () => {
    const long = turn("claude", { reply: "a".repeat(HOOK_REPLY_TEXT_LIMIT + 5) })!;
    assert.strictEqual(long.reply.text?.length, HOOK_REPLY_TEXT_LIMIT);
    assert.isTrue(long.reply.truncated);
    const exact = turn("claude", { reply: "a".repeat(HOOK_REPLY_TEXT_LIMIT) })!;
    assert.isFalse(exact.reply.truncated);
    const pair = "a".repeat(HOOK_REPLY_TEXT_LIMIT - 1) + "😀";
    const cut = turn("claude", { reply: pair })!;
    assert.strictEqual(cut.reply.text?.length, HOOK_REPLY_TEXT_LIMIT - 1);
    assert.isTrue(cut.reply.truncated);
    assert.deepStrictEqual(turn("claude", { reply: null })!.reply, {
      text: null,
      truncated: false,
    });
  });
});

describe("thread payloads", () => {
  it("map thread.created and thread.settled the same for every provider", () => {
    for (const instance of ["claude", "codex", "cursor-acp"]) {
      const t = thread(instance, { issues: [linearIssue] });
      const created = threadCreatedPayload({ event: stamp, thread: t, context: context("d") });
      const settled = threadSettledPayload({
        event: stamp,
        thread: t,
        context: context("d"),
        finalReplyText: "Fixed it.",
      });
      assert.strictEqual(created.type, "thread.created");
      assert.strictEqual(created.provider.instanceId, instance);
      assert.strictEqual(created.provider.model, `${instance}-model`);
      assert.strictEqual(created.issues.linear?.[0]?.key, "ENG-12");
      assert.deepStrictEqual(settled, {
        ...created,
        type: "thread.settled",
        settledAt: "2026-03-01T11:00:00.000Z",
        reply: { text: "Fixed it.", truncated: false },
      });
    }
  });

  it("report an unsettled time as null", () => {
    const payload = threadSettledPayload({
      event: stamp,
      thread: thread("claude", { settledAt: null }),
      context: context("claude"),
      finalReplyText: null,
    });
    assert.isNull(payload.settledAt);
  });

  it("skip a Linear hook on a thread with no Linear link", () => {
    const hook = {
      ...asHook("thread.settled"),
      input: { issue: "${issues.linear.0.key}", body: "${reply.text}" },
    };
    const make = (issues: ReadonlyArray<ThreadIssueLink>) =>
      threadSettledPayload({
        event: stamp,
        thread: thread("codex", { issues }),
        context: context("codex"),
        finalReplyText: "Done",
      });
    assert.deepStrictEqual(renderHookInput(hook.input, make([])), {
      kind: "skip",
      path: "issues.linear.0.key",
    });
    assert.deepStrictEqual(renderHookInput(hook.input, make([githubIssue])), {
      kind: "skip",
      path: "issues.linear.0.key",
    });
    assert.deepStrictEqual(renderHookInput(hook.input, make([githubIssue, linearIssue])), {
      kind: "input",
      input: { issue: "ENG-12", body: "Done" },
    });
  });
});

describe("prompt.submit payload", () => {
  const make = (overrides: Partial<Parameters<typeof promptSubmitPayload>[0]> = {}) =>
    promptSubmitPayload({
      event: { id: "command:1", occurredAt: at },
      thread: thread("claude", { issues: [linearIssue] }),
      context: context("claude"),
      text: "Fix ENG-12",
      guest: false,
      ...overrides,
    });

  it("carries the prompt, who sent it, and the thread's links", () => {
    const payload = make();
    assert.strictEqual(payload.type, "prompt.submit");
    assert.strictEqual(payload.eventId, "command:1");
    assert.deepStrictEqual(payload.prompt, { text: "Fix ENG-12", truncated: false });
    assert.isFalse(payload.guest);
    assert.strictEqual(payload.issues.linear?.[0]?.key, "ENG-12");
    assert.isTrue(make({ guest: true }).guest);
  });

  it("reports the provider the prompt will run on", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const payload = make({ modelSelection: { instanceId, model: "gpt" } });
    assert.strictEqual(payload.provider.instanceId, "codex");
    assert.strictEqual(payload.provider.model, "gpt");
    assert.strictEqual(make().provider.instanceId, "claude");
  });

  it("cuts a prompt past the limit without splitting a character", () => {
    const payload = make({ text: `${"a".repeat(HOOK_PROMPT_TEXT_LIMIT - 1)}😀tail` });
    assert.isTrue(payload.prompt.truncated);
    assert.strictEqual(payload.prompt.text, "a".repeat(HOOK_PROMPT_TEXT_LIMIT - 1));
  });

  it("accepts the prompt fields in a hook's input and rejects reply fields", () => {
    assert.isUndefined(hookPathProblem("prompt.submit", "prompt.text"));
    assert.isUndefined(hookPathProblem("prompt.submit", "guest"));
    assert.isUndefined(hookPathProblem("prompt.submit", "issues.linear.0.key"));
    assert.include(
      hookPathProblem("prompt.submit", "reply.text") ?? "",
      "not in the prompt.submit",
    );
  });

  it("matches only prompt.submit hooks, whatever their onFailure", () => {
    const payload = make();
    assert.isTrue(hookMatchesPayload(asHook("prompt.submit"), payload));
    assert.isTrue(hookMatchesPayload(asHook("prompt.submit", { onFailure: "block" }), payload));
    assert.isFalse(hookMatchesPayload(asHook("thread.settled"), payload));
  });

  it("writes the onFailure default into the reviewed summary", () => {
    const summary = summarizeHook(asHook("prompt.submit", { input: { p: "${prompt.text}" } }));
    assert.deepStrictEqual(summary, {
      event: "prompt.submit",
      server: "linear",
      tool: "save_comment",
      payloadFields: ["prompt.text"],
      onFailure: "continue",
    });
    assert.strictEqual(
      summarizeHook(asHook("prompt.submit", { onFailure: "block" })).onFailure,
      "block",
    );
    assert.notProperty(summarizeHook(asHook("thread.settled")), "onFailure");
  });
});

describe("pull request state changes", () => {
  it("fire on a transition and not on a sync that finds the same state", () => {
    assert.deepStrictEqual(
      pullRequestStateChanges([pullRequestLink(5, "open")], [pullRequestLink(5, "open")]),
      [],
    );
    const [merged] = pullRequestStateChanges(
      [pullRequestLink(5, "open")],
      [pullRequestLink(5, "merged")],
    );
    assert.strictEqual(merged?.previousState, "open");
    assert.strictEqual(merged?.snapshot.state, "merged");
    const [reopened] = pullRequestStateChanges(
      [pullRequestLink(5, "closed")],
      [pullRequestLink(5, "open")],
    );
    assert.strictEqual(reopened?.previousState, "closed");
  });

  it("treat the first known state as a change from nothing", () => {
    for (const before of [[], [pullRequestLink(5, null)]]) {
      const [change] = pullRequestStateChanges(before, [pullRequestLink(5, "open")]);
      assert.isNull(change?.previousState);
    }
  });

  it("ignore pull requests with no state, dismissed ones, and unrelated changes", () => {
    assert.deepStrictEqual(pullRequestStateChanges([], [pullRequestLink(5, null)]), []);
    assert.deepStrictEqual(
      pullRequestStateChanges([], [pullRequestLink(5, "open", { source: "stack-dismissed" })]),
      [],
    );
    assert.deepStrictEqual(
      pullRequestStateChanges(
        [pullRequestLink(5, "open")],
        [pullRequestLink(5, "open", { title: "ignored" } as never), pullRequestLink(6, null)],
      ),
      [],
    );
  });

  it("report each changed pull request of a thread once, keyed by repository and number", () => {
    const changes = pullRequestStateChanges(
      [
        pullRequestLink(5, "open"),
        pullRequestLink(6, "open"),
        pullRequestLink(5, "open", { repository: "fide/other" }),
      ],
      [
        pullRequestLink(5, "merged"),
        pullRequestLink(6, "open"),
        pullRequestLink(5, "open", { repository: "fide/other" }),
        pullRequestLink(8, "open"),
      ],
    );
    assert.deepStrictEqual(
      changes.map((change) => [change.link.number, change.previousState, change.snapshot.state]),
      [
        [5, "open", "merged"],
        [8, null, "open"],
      ],
    );
  });

  it("map a change to the same payload for every provider", () => {
    const [change] = pullRequestStateChanges(
      [pullRequestLink(5, "open")],
      [pullRequestLink(5, "merged")],
    );
    for (const instance of ["claude", "codex", "cursor-acp"]) {
      const payload = pullRequestChangedPayload({
        event: stamp,
        thread: thread(instance, { pullRequests: [pullRequestLink(5, "merged")] }),
        context: context(instance),
        change: change!,
      });
      assert.deepStrictEqual(payload.pullRequest, {
        url: "https://github.com/fide/fide/pull/5",
        repository: "fide/fide",
        number: 5,
        title: "PR 5",
        state: "merged",
        previousState: "open",
        isDraft: false,
      });
      assert.strictEqual(payload.provider.instanceId, instance);
    }
  });
});

describe("hookMatchesPayload", () => {
  const completed = turn("claude")!;
  const failed = turn("claude", { status: "failed" })!;
  const subagent = turn("claude", {
    thread: thread("claude", {
      lineage: {
        parentThreadId: ThreadId.make("thread:parent"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("thread:parent"),
      },
    }),
  })!;

  it("defaults a turn.completed hook to completed turns of top-level threads", () => {
    const hook = asHook("turn.completed");
    assert.isTrue(hookMatchesPayload(hook, completed));
    assert.isFalse(hookMatchesPayload(hook, failed));
    assert.isFalse(hookMatchesPayload(hook, subagent));
  });

  it("widens by statuses and includeSubagents", () => {
    assert.isTrue(hookMatchesPayload(asHook("turn.completed", { statuses: ["failed"] }), failed));
    assert.isFalse(
      hookMatchesPayload(asHook("turn.completed", { statuses: ["failed"] }), completed),
    );
    assert.isTrue(
      hookMatchesPayload(asHook("turn.completed", { includeSubagents: true }), subagent),
    );
    assert.isFalse(
      hookMatchesPayload(asHook("turn.completed", { includeSubagents: false }), subagent),
    );
  });

  it("matches only its own event", () => {
    const [, created, settled, changed] = payloads("claude");
    assert.isTrue(hookMatchesPayload(asHook("thread.created"), created!));
    assert.isFalse(hookMatchesPayload(asHook("thread.created"), settled!));
    assert.isTrue(hookMatchesPayload(asHook("thread.settled"), settled!));
    assert.isTrue(hookMatchesPayload(asHook("pull-request.changed"), changed!));
    assert.isFalse(hookMatchesPayload(asHook("turn.completed"), changed!));
  });
});
