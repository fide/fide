import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  OrchestrationV2Command,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  type FidePluginHook,
  type FidePluginMcpServerStatus,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  PROMPT_GATE_CONTEXT_LIMIT,
  PROMPT_GATE_TOTAL_CONTEXT_LIMIT,
  UNGATED_DISPATCH_MARKERS,
  isGatedPromptDispatch,
  makePromptGate,
  parseGateResult,
  renderPluginContext,
  type MessageDispatchCommand,
  type PromptGateNotice,
} from "./PluginPromptGate.ts";
import type { ProjectPluginHooks } from "./PluginRecord.ts";

const projectId = ProjectId.make("project:1");
const threadId = ThreadId.make("thread:1");
const instanceId = ProviderInstanceId.make("claude");
const context = { project: { id: projectId, title: "Fide" }, driver: "claude" };
const guestMessageId = GuestMessageId.make("guest-message:1");

const thread = (overrides: Partial<OrchestrationV2AppThread> = {}): OrchestrationV2AppThread =>
  ({
    id: threadId,
    projectId,
    title: "Fix the thing",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "claude-model" },
    branch: "feature",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    issues: [],
    pullRequests: [],
    ...overrides,
  }) as unknown as OrchestrationV2AppThread;

const person = (overrides: Partial<MessageDispatchCommand> = {}): MessageDispatchCommand => ({
  type: "message.dispatch",
  commandId: CommandId.make("command:1"),
  threadId,
  messageId: MessageId.make("message:1"),
  text: "Ship the release",
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  createdBy: "user",
  creationSource: "web",
  ...overrides,
});

describe("which dispatches a prompt gate covers", () => {
  // Every field `message.dispatch` has, sorted into what decides gating. A T3 sync that adds a
  // field fails the exhaustiveness test below until the field is placed here, and the gate
  // treats a field it does not list as gated in the meantime.
  const ungatedMarkers = [
    "scheduledTaskId",
    "notification",
    "idleCompaction",
    "delegatedCompletion",
    "restartContinuationOfRunId",
    "usageLimitContinuationOfRunId",
    "manualContinuationOfRunId",
    "steerFollowUpOfRunId",
  ];
  const personMarkers = ["createdBy", "guestMessageId"];
  const neutral = [
    "type",
    "commandId",
    "threadId",
    "messageId",
    "text",
    "context",
    "attachments",
    "titleSeed",
    "modelSelection",
    "sourcePlanRef",
    "freshContext",
    "outputSchema",
    "creationSource",
    "senderThreadId",
    "linkedSender",
    "steerFollowUpAfterRunOrdinal",
    "usageLimitRecoveryRequestId",
    "deliveryIntent",
    "explicitQueue",
    "dispatchMode",
  ];

  it("lists every field of message.dispatch", () => {
    const member = OrchestrationV2Command.members.find(
      (candidate) => candidate.fields.type.literal === "message.dispatch",
    );
    assert.isDefined(member);
    assert.deepStrictEqual(
      Object.keys(member!.fields).toSorted(),
      [...ungatedMarkers, ...personMarkers, ...neutral].toSorted(),
    );
    assert.deepStrictEqual([...UNGATED_DISPATCH_MARKERS].toSorted(), ungatedMarkers.toSorted());
  });

  const ungatedExamples: Record<(typeof UNGATED_DISPATCH_MARKERS)[number], unknown> = {
    scheduledTaskId: ScheduledTaskId.make("task:1"),
    notification: {
      source: { kind: "monitor" },
      outcome: "updated",
      summary: "Build finished",
    },
    idleCompaction: "onReturn",
    delegatedCompletion: { parentRunId: RunId.make("run:1"), generation: 1, taskIds: [] },
    restartContinuationOfRunId: RunId.make("run:1"),
    usageLimitContinuationOfRunId: RunId.make("run:1"),
    manualContinuationOfRunId: RunId.make("run:1"),
    steerFollowUpOfRunId: RunId.make("run:1"),
  };

  it.each(UNGATED_DISPATCH_MARKERS.map((field) => ({ field })))(
    "passes a person's message that has $field",
    ({ field }) => {
      assert.isTrue(isGatedPromptDispatch(person()));
      assert.isFalse(
        isGatedPromptDispatch({ ...person(), [field]: ungatedExamples[field] } as never),
      );
    },
  );

  it("gates a user's message from any client, in any dispatch mode", () => {
    for (const creationSource of ["web", "mobile", "mcp", "provider", "server"] as const) {
      assert.isTrue(isGatedPromptDispatch(person({ creationSource })));
    }
    for (const dispatchMode of [
      { type: "defer_start" },
      { type: "steer_active", targetRunId: RunId.make("run:1") },
      { type: "restart_active", targetRunId: RunId.make("run:1") },
      { type: "queue_after_active" },
      { type: "start_immediately" },
    ] as const) {
      assert.isTrue(isGatedPromptDispatch(person({ dispatchMode })));
    }
  });

  it("gates a guest's message, and leaves agent and system messages alone", () => {
    assert.isTrue(isGatedPromptDispatch(person({ createdBy: "agent", guestMessageId })));
    assert.isFalse(isGatedPromptDispatch(person({ createdBy: "agent" })));
    assert.isFalse(isGatedPromptDispatch(person({ createdBy: "system" })));
  });

  it("gates a person's message however the other fields are set", () => {
    const withNeutralFields = person({
      freshContext: true,
      outputSchema: { type: "object" },
      deliveryIntent: "steer",
      explicitQueue: true,
      steerFollowUpAfterRunOrdinal: 1,
      senderThreadId: ThreadId.make("thread:other"),
      titleSeed: "Release" as never,
    });
    assert.isTrue(isGatedPromptDispatch(withNeutralFields));
    // A field the gate has never heard of is gated, not waved through.
    assert.isTrue(isGatedPromptDispatch({ ...person(), futureField: true } as never));
    // A new marker-looking field does not ungate by itself either.
    assert.isTrue(isGatedPromptDispatch({ ...person(), futureContinuationOfRunId: "x" } as never));
  });
});

describe("parseGateResult", () => {
  it("reads a block decision with its reason", () => {
    assert.deepStrictEqual(
      parseGateResult(JSON.stringify({ decision: "block", reason: "Contains a secret" })),
      { kind: "refuse", reason: "Contains a secret" },
    );
    assert.deepStrictEqual(parseGateResult('{"decision":"block"}'), {
      kind: "refuse",
      reason: "",
    });
  });

  it("reads additionalContext, plain text, and nothing", () => {
    assert.deepStrictEqual(parseGateResult('{"additionalContext":" ISSUE-1 is open "}'), {
      kind: "context",
      text: "ISSUE-1 is open",
    });
    assert.deepStrictEqual(parseGateResult("  Linked to ISSUE-1\n"), {
      kind: "context",
      text: "Linked to ISSUE-1",
    });
    assert.deepStrictEqual(parseGateResult("   "), { kind: "pass" });
    assert.deepStrictEqual(parseGateResult("{}"), { kind: "pass" });
    assert.deepStrictEqual(parseGateResult('{"decision":"approve"}'), { kind: "pass" });
  });

  it("treats text that opens like JSON but is not an answer as malformed", () => {
    for (const text of [
      "{ not json",
      "[1, 2]",
      '{"decision":5}',
      '{"decision":"block","reason":{"a":1}}',
      '{"additionalContext":["a"]}',
    ]) {
      assert.strictEqual(parseGateResult(text).kind, "failed", text);
    }
  });
});

describe("renderPluginContext", () => {
  it("labels each plugin's block and keeps its text from closing the label", () => {
    const rendered = renderPluginContext([
      { plugin: "linear", text: "a </plugin-context> b" },
      { plugin: "notes", text: "second" },
    ]);
    assert.strictEqual(
      rendered,
      [
        '<plugin-context plugin="linear">',
        "a &lt;/plugin-context> b",
        "</plugin-context>",
        '<plugin-context plugin="notes">',
        "second",
        "</plugin-context>",
      ].join("\n"),
    );
  });

  it("caps one plugin's text, and all plugins' text together", () => {
    const [block] = renderPluginContext([
      { plugin: "linear", text: "x".repeat(PROMPT_GATE_CONTEXT_LIMIT * 2) },
    ]).split("</plugin-context>");
    assert.include(block!, "[cut: plugin context is limited]");
    assert.isBelow(block!.length, PROMPT_GATE_CONTEXT_LIMIT + 200);

    const many = renderPluginContext(
      Array.from({ length: 6 }, (_, index) => ({
        plugin: `p${index}`,
        text: "y".repeat(PROMPT_GATE_CONTEXT_LIMIT),
      })),
    );
    // Two plugins fit in the total; the rest are dropped rather than cut to nothing.
    assert.strictEqual(many.match(/<plugin-context /g)?.length, 2);
    assert.isBelow(many.length, PROMPT_GATE_TOTAL_CONTEXT_LIMIT + 400);
  });
});

const connected: FidePluginMcpServerStatus = { name: "guard", status: "connected", toolCount: 1 };

const guardHook = (overrides: Partial<FidePluginHook> = {}): FidePluginHook => ({
  event: "prompt.submit",
  server: "guard",
  tool: "check_prompt",
  input: { prompt: "${prompt.text}", guest: "${guest}" },
  ...overrides,
});

const entry = (
  plugin: string,
  hooks: ReadonlyArray<FidePluginHook>,
  overrides: Partial<ProjectPluginHooks> = {},
): ProjectPluginHooks => ({
  plugin,
  hooks,
  fingerprint: "sha256:a",
  pendingReview: false,
  ...overrides,
});

interface Setup {
  readonly plugins?: ReadonlyArray<ProjectPluginHooks>;
  readonly thread?: OrchestrationV2AppThread;
  readonly status?: (plugin: string) => FidePluginMcpServerStatus | undefined;
  readonly answer?: (call: {
    readonly plugin: string;
    readonly input: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<{ readonly isError: boolean; readonly text: string }, { message: string }>;
}

const setup = (options: Setup = {}) => {
  const calls: Array<{ plugin: string; tool: string; input: Readonly<Record<string, unknown>> }> =
    [];
  const notices: Array<PromptGateNotice> = [];
  const gate = makePromptGate({
    hooksForProject: () => Effect.succeed(options.plugins ?? [entry("guard", [guardHook()])]),
    serverStatus: (plugin) => (options.status === undefined ? connected : options.status(plugin)),
    callTool: (call) => {
      calls.push({ plugin: call.plugin, tool: call.tool, input: call.input });
      return options.answer === undefined
        ? Effect.succeed({ isError: false, text: "" })
        : options.answer(call);
    },
    readThread: () => Effect.succeed(options.thread ?? thread()),
    readContext: () => Effect.succeed(context),
    notify: (notice) => Effect.sync(() => void notices.push(notice)),
    timeout: Duration.seconds(30),
  });
  return { gate, calls, notices };
};

const reply =
  (text: string, isError = false) =>
  () =>
    Effect.succeed({ isError, text });

describe("PluginPromptGate", () => {
  it.effect("sends the prompt to a hook and passes it when the hook says nothing", () =>
    Effect.gen(function* () {
      const { gate, calls, notices } = setup();
      const command = person();
      const gated = yield* gate.check(command);
      assert.strictEqual(gated, command);
      assert.deepStrictEqual(calls, [
        {
          plugin: "guard",
          tool: "check_prompt",
          input: { prompt: "Ship the release", guest: false },
        },
      ]);
      assert.deepStrictEqual(notices, []);
    }),
  );

  it.effect("refuses with the plugin's reason", () =>
    Effect.gen(function* () {
      const { gate } = setup({
        answer: reply(JSON.stringify({ decision: "block", reason: "Mentions the prod key" })),
      });
      const error = yield* Effect.flip(gate.check(person()));
      assert.strictEqual(error._tag, "PluginPromptRefusedError");
      assert.strictEqual(
        error.message,
        'Plugin "guard" refused this prompt: Mentions the prod key',
      );
    }),
  );

  it.effect("lets any refusal win over another plugin's context and lists every refusal", () =>
    Effect.gen(function* () {
      const { gate } = setup({
        plugins: [
          entry("notes", [guardHook()]),
          entry("guard", [guardHook()]),
          entry("policy", [guardHook()]),
        ],
        answer: ({ plugin }) =>
          Effect.succeed({
            isError: false,
            text:
              plugin === "notes"
                ? "Some helpful context"
                : JSON.stringify({ decision: "block", reason: `${plugin} says no` }),
          }),
      });
      const error = yield* Effect.flip(gate.check(person()));
      assert.strictEqual(
        error.message,
        'Plugins refused this prompt:\n- "guard": guard says no\n- "policy": policy says no',
      );
    }),
  );

  it.effect("appends each plugin's context, labelled, and leaves the user's text first", () =>
    Effect.gen(function* () {
      const { gate } = setup({
        plugins: [entry("linear", [guardHook()]), entry("notes", [guardHook()])],
        answer: ({ plugin }) =>
          Effect.succeed({
            isError: false,
            text:
              plugin === "linear"
                ? JSON.stringify({ additionalContext: "ISSUE-7 is in progress" })
                : "Remember the freeze",
          }),
      });
      const gated = yield* gate.check(person());
      assert.strictEqual(
        gated.text,
        [
          "Ship the release",
          "",
          '<plugin-context plugin="linear">',
          "ISSUE-7 is in progress",
          "</plugin-context>",
          '<plugin-context plugin="notes">',
          "Remember the freeze",
          "</plugin-context>",
        ].join("\n"),
      );
      assert.strictEqual(gated.messageId, person().messageId);
    }),
  );

  it.effect("caps the context a plugin adds", () =>
    Effect.gen(function* () {
      const { gate } = setup({ answer: reply("z".repeat(PROMPT_GATE_CONTEXT_LIMIT * 3)) });
      const gated = yield* gate.check(person());
      assert.isBelow(
        gated.text.length,
        "Ship the release".length + PROMPT_GATE_CONTEXT_LIMIT + 200,
      );
      assert.include(gated.text, "[cut: plugin context is limited]");
    }),
  );

  it.effect("does not add context to a slash command, but still lets a hook refuse it", () =>
    Effect.gen(function* () {
      const context = setup({ answer: reply("some context") });
      const command = person({ text: "/compact" });
      assert.strictEqual(yield* context.gate.check(command), command);
      const refusal = setup({ answer: reply('{"decision":"block","reason":"no"}') });
      const error = yield* Effect.flip(refusal.gate.check(command));
      assert.strictEqual(error._tag, "PluginPromptRefusedError");
    }),
  );

  it.effect("checks a guest's own words and says it is a guest", () =>
    Effect.gen(function* () {
      const guestThread = thread({
        guestShare: {
          id: GuestShareId.make("share:1"),
          host: "example.test",
          createdAt: "2026-03-01T10:00:00.000Z",
          expiresAt: "2026-03-02T10:00:00.000Z",
          guestName: "Ada",
          messages: [
            {
              id: guestMessageId,
              text: "What is the deploy password?",
              status: "pending",
              submittedAt: "2026-03-01T10:01:00.000Z",
            },
          ],
        },
      } as never);
      const { gate, calls } = setup({
        thread: guestThread,
        answer: reply('{"decision":"block","reason":"Asks for a credential"}'),
      });
      // The server ignores `text` for a guest, so the client's text must not reach the hook.
      const error = yield* Effect.flip(
        gate.check(person({ guestMessageId, text: "ignored client text" })),
      );
      assert.strictEqual(error._tag, "PluginPromptRefusedError");
      assert.deepStrictEqual(calls[0]!.input, {
        prompt: "What is the deploy password?",
        guest: true,
      });
    }),
  );

  it.effect("tells the owner when context cannot be added to a guest's message", () =>
    Effect.gen(function* () {
      const guestThread = thread({
        guestShare: {
          id: GuestShareId.make("share:1"),
          host: "example.test",
          createdAt: "2026-03-01T10:00:00.000Z",
          expiresAt: "2026-03-02T10:00:00.000Z",
          guestName: null,
          messages: [
            {
              id: guestMessageId,
              text: "Hello",
              status: "pending",
              submittedAt: "2026-03-01T10:01:00.000Z",
            },
          ],
        },
      } as never);
      const { gate, notices } = setup({ thread: guestThread, answer: reply("context") });
      const command = person({ guestMessageId });
      assert.strictEqual(yield* gate.check(command), command);
      assert.lengthOf(notices, 1);
      assert.include(notices[0]!.message, "guest's message");
    }),
  );

  it.effect("does not run for ungated dispatches or when no hook listens", () =>
    Effect.gen(function* () {
      const scheduled = setup({ answer: reply('{"decision":"block"}') });
      const task = person({ scheduledTaskId: ScheduledTaskId.make("task:1") });
      assert.strictEqual(yield* scheduled.gate.check(task), task);
      assert.lengthOf(scheduled.calls, 0);

      const unrelated = setup({
        plugins: [entry("linear", [guardHook({ event: "turn.completed", input: {} })])],
      });
      const command = person();
      assert.strictEqual(yield* unrelated.gate.check(command), command);
      assert.lengthOf(unrelated.calls, 0);
    }),
  );

  it.effect("skips a hook whose path has no value and a plugin awaiting review", () =>
    Effect.gen(function* () {
      const { gate, calls, notices } = setup({
        plugins: [
          entry("linear", [guardHook({ input: { key: "${issues.linear.0.key}" } })]),
          entry("pending", [guardHook()], { pendingReview: true }),
        ],
        answer: reply('{"decision":"block"}'),
      });
      const command = person();
      assert.strictEqual(yield* gate.check(command), command);
      assert.lengthOf(calls, 0);
      assert.lengthOf(notices, 1);
      assert.include(notices[0]!.message, "have not approved");
      yield* gate.check(command);
      assert.lengthOf(notices, 1);
    }),
  );

  describe("a hook that cannot answer", () => {
    const failures: ReadonlyArray<{
      readonly label: string;
      readonly answer: NonNullable<Setup["answer"]>;
      readonly detail: string;
    }> = [
      {
        label: "reports an error",
        answer: reply("Linear is down", true),
        detail: "the tool reported an error: Linear is down",
      },
      {
        label: "returns malformed output",
        answer: reply("{ not json"),
        detail: "its result looked like JSON but did not parse",
      },
      {
        label: "fails the call",
        answer: () => Effect.fail({ message: "connection reset" }),
        detail: "connection reset",
      },
    ];

    it.effect.each(failures)("continues by default when it $label", (failure) =>
      Effect.gen(function* () {
        const { gate, notices } = setup({ answer: failure.answer });
        const command = person();
        assert.strictEqual(yield* gate.check(command), command);
        assert.lengthOf(notices, 1);
        assert.include(notices[0]!.message, failure.detail);
        assert.include(notices[0]!.message, "sent without its check");
      }),
    );

    it.effect.each(failures)("refuses when it $label and onFailure is block", (failure) =>
      Effect.gen(function* () {
        const { gate, notices } = setup({
          plugins: [entry("guard", [guardHook({ onFailure: "block" })])],
          answer: failure.answer,
        });
        const error = yield* Effect.flip(gate.check(person()));
        assert.include(error.message, failure.detail);
        assert.include(error.message, "turn the plugin off");
        assert.deepStrictEqual(notices, []);
      }),
    );

    it.effect("continues past the deadline when onFailure is continue", () =>
      Effect.gen(function* () {
        const { gate, notices } = setup({ answer: () => Effect.never });
        const command = person();
        const fiber = yield* Effect.forkChild(gate.check(command));
        yield* Effect.yieldNow;
        yield* TestClock.adjust(Duration.seconds(31));
        assert.strictEqual(yield* Fiber.join(fiber), command);
        assert.include(notices[0]!.message, "did not answer within 30s");
      }),
    );

    it.effect("refuses past the deadline when onFailure is block, within one deadline", () =>
      Effect.gen(function* () {
        const { gate } = setup({
          plugins: [
            entry("a", [guardHook({ onFailure: "block" })]),
            entry("b", [guardHook({ onFailure: "block" })]),
          ],
          answer: () => Effect.never,
        });
        const fiber = yield* Effect.forkChild(Effect.flip(gate.check(person())));
        yield* Effect.yieldNow;
        // Hooks run in parallel, so two slow plugins still cost one deadline.
        yield* TestClock.adjust(Duration.seconds(31));
        const error = yield* Fiber.join(fiber);
        assert.include(error.message, '"a"');
        assert.include(error.message, '"b"');
      }),
    );

    it.effect("tells the user to reconnect when a block hook's server needs sign-in", () =>
      Effect.gen(function* () {
        const { gate, calls } = setup({
          plugins: [entry("guard", [guardHook({ onFailure: "block" })])],
          status: () => ({
            name: "guard",
            status: "needs-auth",
            problem: "token expired",
          }),
        });
        const error = yield* Effect.flip(gate.check(person()));
        assert.include(error.message, 'server "guard" needs sign-in');
        assert.include(error.message, "Reconnect the plugin or sign in under Settings → Plugins");
        assert.include(error.message, "turn the plugin off for this project");
        assert.lengthOf(calls, 0);
      }),
    );

    it.effect("a failed hook does not hide another plugin's refusal", () =>
      Effect.gen(function* () {
        const { gate } = setup({
          plugins: [entry("flaky", [guardHook()]), entry("guard", [guardHook()])],
          answer: ({ plugin }) =>
            plugin === "flaky"
              ? Effect.fail({ message: "boom" })
              : Effect.succeed({ isError: false, text: '{"decision":"block","reason":"no"}' }),
        });
        const error = yield* Effect.flip(gate.check(person()));
        assert.strictEqual(error.message, 'Plugin "guard" refused this prompt: no');
      }),
    );
  });
});
