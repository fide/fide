// oxlint-disable effecttsgo/node-builtin-import -- Builds credential file paths the fake filesystem serves.
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  NodeId,
  type OrchestrationV2Command,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { CLOUD_CONNECT_SUBJECT } from "../auth/EnvironmentAuth.ts";
import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { CLOUD_LINKED_USER_ID } from "../cloud/config.ts";
import {
  recordPairingIdentity,
  readCallerContext,
  recordMintIdentity,
  type FideCaller,
} from "./linkIdentity.ts";
import { createProviderAuthInspector, type AuthFileSystem } from "./providerEligibility.ts";
import {
  createWarmSessionCredentials,
  ENVIRONMENT_API_KEY_TURN_POLICY,
  EXTERNAL_TURN_POLICY,
  FideProviderGuardDependencyError,
  makeProviderTurnGuard,
  REMOTE_MCP_CALLER,
  type ProviderTurnPolicy,
  resolveProviderAuthTarget,
  turnGateFor,
  turnStartTarget,
  type LiveProviderSession,
} from "./providerTurnGuard.ts";

const WORKSPACE_LINK = "workspace_acme";
const OWNER = "workspace_acme:user_owner";
const TEAMMATE = "workspace_acme:user_teammate";
const HOME = "/home/test";
const CLAUDE_CREDENTIALS = NodePath.join(HOME, ".claude", ".credentials.json");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const THREAD = ThreadId.make("thread-1");
const SESSION = ProviderSessionId.make("session-1");

function memorySecrets(): ServerSecretStore.ServerSecretStore["Service"] {
  const values = new Map<string, Uint8Array>();
  return {
    get: (name) => Effect.sync(() => Option.fromNullishOr(values.get(name))),
    set: (name, value) => Effect.sync(() => void values.set(name, value)),
    create: (name, value) => Effect.sync(() => void values.set(name, value)),
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name) => Effect.sync(() => void values.delete(name)),
  };
}

function fakeFileSystem() {
  const files = new Map<string, { text: string; mtimeMs: number }>();
  const fileSystem: AuthFileSystem = {
    stat: async (file) => {
      const entry = files.get(file);
      return entry ? { mtimeMs: entry.mtimeMs, size: entry.text.length } : null;
    },
    readText: async (file) => files.get(file)?.text ?? null,
  };
  return {
    fileSystem,
    write: (file: string, text: string, mtimeMs: number) => files.set(file, { text, mtimeMs }),
  };
}

const connectCaller = (thumbprint: string): FideCaller => ({
  session: { subject: CLOUD_CONNECT_SUBJECT, proofKeyThumbprint: thumbprint },
  isLoopback: false,
});

function harness(policy?: ProviderTurnPolicy) {
  const secrets = memorySecrets();
  const files = fakeFileSystem();
  const environment: Record<string, string | undefined> = {};
  const state = {
    caller: connectCaller("teammate-key"),
    live: [] as Array<LiveProviderSession>,
    busy: false,
    released: [] as Array<string>,
  };
  const guard = makeProviderTurnGuard({
    policy,
    credentials: {
      inspector: createProviderAuthInspector({ fileSystem: files.fileSystem }),
      sessions: createWarmSessionCredentials(),
    },
    readContext: Effect.suspend(() => readCallerContext(secrets, state.caller)).pipe(
      Effect.mapError(
        (cause) => new FideProviderGuardDependencyError({ operation: "read-context", cause }),
      ),
    ),
    listInstances: Effect.succeed([
      { instanceId: CLAUDE, driver: ProviderDriverKind.make("claudeAgent") },
    ]),
    resolveAuthTarget: () =>
      Effect.sync(() => ({
        provider: "claudeAgent",
        input: { provider: "claudeAgent", environment: { ...environment }, homeDirectory: HOME },
      })),
    threadState: () =>
      Effect.succeed({ instanceId: CLAUDE, liveSessions: () => Effect.sync(() => state.live) }),
    releaseIdle: (sessionId) =>
      Effect.sync(() => {
        if (state.busy) return false;
        state.released.push(sessionId);
        state.live = state.live.filter((session) => session.id !== sessionId);
        return true;
      }),
  });

  const link = (linkUserId: string) =>
    secrets.set(CLOUD_LINKED_USER_ID, new TextEncoder().encode(linkUserId));
  const mint = (input: {
    readonly thumbprint: string;
    readonly ownerUserId?: string | null;
    readonly callerUserId?: string;
  }) =>
    Effect.gen(function* () {
      const linkUserId = Option.getOrThrow(yield* secrets.get(CLOUD_LINKED_USER_ID));
      yield* recordMintIdentity(secrets, {
        linkUserId: new TextDecoder().decode(linkUserId),
        proof: {
          clientProofKeyThumbprint: input.thumbprint,
          ...(input.ownerUserId === undefined ? {} : { ownerUserId: input.ownerUserId }),
          ...(input.callerUserId === undefined ? {} : { callerUserId: input.callerUserId }),
        },
      });
    });
  const useApiKey = (key: string) => {
    environment.ANTHROPIC_API_KEY = key;
  };
  const claudeLogin = (plan: string, mtimeMs: number) => {
    delete environment.ANTHROPIC_API_KEY;
    files.write(
      CLAUDE_CREDENTIALS,
      JSON.stringify({ claudeAiOauth: { subscriptionType: plan } }),
      mtimeMs,
    );
  };
  const turn = () => guard.checkTurn({ threadId: THREAD }).pipe(Effect.exit);
  return { secrets, state, guard, environment, link, mint, useApiKey, claudeLogin, turn };
}

function rejection(exit: Exit.Exit<void, { readonly message: string; readonly reason: string }>) {
  assert.isTrue(Exit.isFailure(exit), "expected the turn to be rejected");
  const failure = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : null;
  assert.isDefined(failure);
  return failure!;
}

describe("provider turn guard", () => {
  it.effect("lets the environment owner run OAuth and commercial turns on a shared link", () =>
    Effect.gen(function* () {
      const h = harness();
      yield* h.link(WORKSPACE_LINK);
      yield* h.mint({ thumbprint: "owner-key", ownerUserId: OWNER, callerUserId: OWNER });
      h.state.caller = connectCaller("owner-key");

      h.claudeLogin("max", 1);
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      h.useApiKey("sk-ant-1");
      assert.isTrue(Exit.isSuccess(yield* h.turn()));

      const eligibility = yield* h.guard.eligibility();
      assert.isFalse(eligibility.restricted);
      assert.deepEqual(eligibility.providers, [
        { instanceId: CLAUDE, driver: ProviderDriverKind.make("claudeAgent"), allowed: true },
      ]);
    }),
  );

  it.effect.each([
    { label: "a non-owner member", ownerUserId: OWNER },
    { label: "a team-owned sandbox", ownerUserId: null },
  ])("holds $label to commercial credentials", ({ ownerUserId }) =>
    Effect.gen(function* () {
      const h = harness();
      yield* h.link(WORKSPACE_LINK);
      yield* h.mint({ thumbprint: "teammate-key", ownerUserId, callerUserId: TEAMMATE });

      h.claudeLogin("pro", 1);
      const personal = rejection(yield* h.turn());
      assert.strictEqual(personal.reason, "personal-oauth");
      assert.match(personal.message, /personal Claude Pro login/);
      assert.match(
        personal.message,
        ownerUserId === null ? /a workspace admin needs/ : /the environment owner needs/,
      );

      h.claudeLogin("team", 2);
      assert.strictEqual(rejection(yield* h.turn()).reason, "seat-oauth");

      h.claudeLogin("future-plan", 3);
      assert.strictEqual(rejection(yield* h.turn()).reason, "oauth-unknown-plan");

      const eligibility = yield* h.guard.eligibility();
      assert.isTrue(eligibility.restricted);
      assert.strictEqual(eligibility.providers[0]?.allowed, false);
      assert.match(eligibility.providers[0]?.message ?? "", /subscription login/);

      h.useApiKey("sk-ant-1");
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
    }),
  );

  it.effect("blocks unknown auth and a connection with no recorded caller", () =>
    Effect.gen(function* () {
      const h = harness();
      yield* h.link(WORKSPACE_LINK);
      yield* h.mint({ thumbprint: "teammate-key", ownerUserId: OWNER, callerUserId: TEAMMATE });
      assert.strictEqual(rejection(yield* h.turn()).reason, "unknown-auth");

      // The owner's id alone does not exempt a client the relay never named.
      h.state.caller = connectCaller("unminted-key");
      h.claudeLogin("max", 1);
      assert.strictEqual(rejection(yield* h.turn()).reason, "personal-oauth");
    }),
  );

  it.effect("rejects a warm session's next turn after `claude login` replaces an API key", () =>
    Effect.gen(function* () {
      const h = harness();
      yield* h.link(WORKSPACE_LINK);
      yield* h.mint({ thumbprint: "teammate-key", ownerUserId: OWNER, callerUserId: TEAMMATE });
      h.useApiKey("sk-ant-1");
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      // The provider session opens after the checked turn and is reused while nothing changes.
      h.state.live = [{ id: SESSION, createdAtMs: 1 }];
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      assert.deepEqual(h.state.released, []);

      h.claudeLogin("max", 5);
      assert.strictEqual(rejection(yield* h.turn()).reason, "personal-oauth");
    }),
  );

  it.effect("recycles a warm session whose commercial credential changed", () =>
    Effect.gen(function* () {
      const h = harness();
      yield* h.link(WORKSPACE_LINK);
      yield* h.mint({ thumbprint: "teammate-key", ownerUserId: OWNER, callerUserId: TEAMMATE });
      h.useApiKey("sk-ant-1");
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      h.state.live = [{ id: SESSION, createdAtMs: 1 }];

      h.useApiKey("sk-ant-2");
      h.state.busy = true;
      assert.strictEqual(rejection(yield* h.turn()).reason, "session-busy");
      h.state.busy = false;
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      assert.deepEqual(h.state.released, [SESSION]);
    }),
  );

  it.effect("applies a relink from Personal to Shared on the next turn", () =>
    Effect.gen(function* () {
      const h = harness();
      yield* h.link("workspace_acme:user_owner");
      h.claudeLogin("max", 1);
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      // A session the unrestricted turn opened, whose credential the guard never recorded.
      h.state.live = [{ id: SESSION, createdAtMs: -1 }];

      yield* h.link(WORKSPACE_LINK);
      yield* h.mint({ thumbprint: "teammate-key", ownerUserId: OWNER, callerUserId: TEAMMATE });
      assert.strictEqual(rejection(yield* h.turn()).reason, "personal-oauth");

      h.useApiKey("sk-ant-1");
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      assert.deepEqual(h.state.released, [SESSION]);
    }),
  );

  it.effect("does not carry a caller recorded under another link", () =>
    Effect.gen(function* () {
      const h = harness();
      yield* h.link(WORKSPACE_LINK);
      yield* h.mint({ thumbprint: "owner-key", ownerUserId: OWNER, callerUserId: OWNER });
      yield* h.link("workspace_other");
      h.state.caller = connectCaller("owner-key");
      h.claudeLogin("max", 1);
      assert.strictEqual(rejection(yield* h.turn()).reason, "personal-oauth");
    }),
  );

  it.effect("leaves Personal, local, and loopback turns unrestricted", () =>
    Effect.gen(function* () {
      const h = harness();
      h.claudeLogin("max", 1);
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      assert.strictEqual((yield* h.guard.eligibility()).accessScope, "local");

      yield* h.link("workspace_acme:user_owner");
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      assert.strictEqual((yield* h.guard.eligibility()).accessScope, "personal");

      yield* h.link(WORKSPACE_LINK);
      h.state.caller = { session: { subject: "desktop-bootstrap" }, isLoopback: true };
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      assert.isFalse((yield* h.guard.eligibility()).restricted);
    }),
  );

  it("starts turns only for message and run commands, and for delegated tasks on a new thread", () => {
    const modelSelection = { instanceId: CLAUDE, model: "claude-sonnet" };
    const commandId = CommandId.make("command-1");
    const fork = {
      type: "thread.fork",
      commandId,
      sourceThreadId: THREAD,
      targetThreadId: ThreadId.make("thread-2"),
      sourcePoint: { type: "latest_stable" },
    } as unknown as OrchestrationV2Command;
    const providerSwitch: OrchestrationV2Command = {
      type: "provider.switch",
      commandId,
      threadId: THREAD,
      modelSelection,
    };
    const delegate = {
      type: "delegated_task.request",
      commandId,
      parentThreadId: THREAD,
      parentRunId: RunId.make("run-1"),
      parentNodeId: NodeId.make("node-1"),
      task: "Review the diff",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
    } as unknown as OrchestrationV2Command;
    // Fork and switch only change thread state; the next `message.dispatch` is checked.
    assert.isNull(turnStartTarget(fork));
    assert.isNull(turnStartTarget(providerSwitch));
    assert.deepEqual(turnStartTarget(delegate), { newThreadInstanceId: CLAUDE });
  });

  it.effect("holds outside MCP clients to commercial credentials on a Shared link", () =>
    Effect.gen(function* () {
      const h = harness();
      const gate = turnGateFor(h.guard);
      yield* h.link(WORKSPACE_LINK);
      // Even with the owner on record, an MCP client is never proven to be the owner.
      yield* h.mint({ thumbprint: "owner-key", ownerUserId: OWNER, callerUserId: OWNER });
      h.state.caller = REMOTE_MCP_CALLER;
      h.claudeLogin("max", 1);
      for (const exit of [
        yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit),
        yield* gate.checkTarget({ threadId: THREAD }).pipe(Effect.exit),
        yield* h.turn(),
      ]) {
        assert.strictEqual(rejection(exit).reason, "personal-oauth");
      }
      h.claudeLogin("team", 2);
      assert.strictEqual(
        rejection(yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit)).reason,
        "seat-oauth",
      );

      h.useApiKey("sk-ant-1");
      assert.isTrue(
        Exit.isSuccess(yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit)),
      );
      assert.isTrue(
        Exit.isSuccess(yield* gate.checkTarget({ threadId: THREAD }).pipe(Effect.exit)),
      );
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
    }),
  );

  it.effect("identifies sandbox creator and teammate over direct Fide pairing sessions", () =>
    Effect.gen(function* () {
      const h = harness();
      // Even before CLOUD_LINKED_USER_ID is written, sandbox pairing records workspace ownership
      // and binds each connecting browser's DPoP thumbprint without changing `one-time-token`.
      yield* recordPairingIdentity(h.secrets, {
        linkUserId: WORKSPACE_LINK,
        ownerUserId: OWNER,
        callerUserId: OWNER,
        proofKeyThumbprint: "sandbox-owner-key",
      });
      yield* recordPairingIdentity(h.secrets, {
        linkUserId: WORKSPACE_LINK,
        ownerUserId: OWNER,
        callerUserId: TEAMMATE,
        proofKeyThumbprint: "sandbox-teammate-key",
      });
      h.claudeLogin("max", 1);

      h.state.caller = {
        session: { subject: "one-time-token", proofKeyThumbprint: "sandbox-owner-key" },
        isLoopback: false,
      };
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
      assert.isFalse((yield* h.guard.eligibility()).restricted);

      h.state.caller = {
        session: { subject: "one-time-token", proofKeyThumbprint: "sandbox-teammate-key" },
        isLoopback: true,
      };
      assert.strictEqual(rejection(yield* h.turn()).reason, "personal-oauth");
      const teammateCtx = yield* h.guard.readContext;
      assert.strictEqual(teammateCtx.callerUserId, TEAMMATE);
      assert.strictEqual(teammateCtx.ownerUserId, OWNER);
      assert.isFalse(teammateCtx.isLoopback);
    }),
  );

  it.effect(
    "blocks non-owner subscription sign-in on Shared environments while allowing owner",
    () =>
      Effect.gen(function* () {
        const h = harness();
        yield* h.link(WORKSPACE_LINK);
        yield* h.mint({ thumbprint: "owner-key", ownerUserId: OWNER, callerUserId: OWNER });
        yield* h.mint({ thumbprint: "mate-key", ownerUserId: OWNER, callerUserId: TEAMMATE });

        h.state.caller = connectCaller("owner-key");
        assert.isTrue(
          Exit.isSuccess(
            yield* h.guard
              .checkProviderAuth({ instanceId: CLAUDE, operation: "start", methodId: "claudeai" })
              .pipe(Effect.exit),
          ),
        );

        h.state.caller = connectCaller("mate-key");
        assert.isTrue(
          Exit.isFailure(
            yield* h.guard
              .checkProviderAuth({ instanceId: CLAUDE, operation: "start", methodId: "claudeai" })
              .pipe(Effect.exit),
          ),
        );
        assert.isTrue(
          Exit.isFailure(
            yield* h.guard
              .checkProviderAuth({
                instanceId: CLAUDE,
                operation: "complete",
                alwaysBlockForNonOwner: true,
              })
              .pipe(Effect.exit),
          ),
        );
      }),
  );

  it.effect("leaves outside MCP clients unrestricted on Personal and local hosts", () =>
    Effect.gen(function* () {
      const h = harness();
      const gate = turnGateFor(h.guard);
      h.state.caller = REMOTE_MCP_CALLER;
      h.claudeLogin("max", 1);
      assert.isTrue(
        Exit.isSuccess(yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit)),
      );
      yield* h.link("workspace_acme:user_owner");
      assert.isTrue(
        Exit.isSuccess(yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit)),
      );
      assert.isTrue(Exit.isSuccess(yield* h.turn()));
    }),
  );

  it.effect(
    "leaves CLAUDE_CONFIG_DIR unset for default Claude instances so ~/.claude.json primaryApiKey is detected",
    () =>
      Effect.gen(function* () {
        const defaultTarget = yield* resolveProviderAuthTarget({
          instanceId: CLAUDE,
          driver: ProviderDriverKind.make("claudeAgent"),
          instanceEnvironment: undefined,
          config: {},
        });
        assert.isUndefined(defaultTarget.input.environment.CLAUDE_CONFIG_DIR);
        assert.strictEqual(defaultTarget.input.homeDirectory, HOME);

        const customTarget = yield* resolveProviderAuthTarget({
          instanceId: CLAUDE,
          driver: ProviderDriverKind.make("claudeAgent"),
          instanceEnvironment: undefined,
          config: { homePath: "/srv/claude-console" },
        });
        assert.strictEqual(customTarget.input.environment.CLAUDE_CONFIG_DIR, "/srv/claude-console");
      }).pipe(
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provideService(HostProcess.HomeDirectory, HOME),
        Effect.provide(NodeServices.layer),
      ),
  );

  describe("Environment API keys", () => {
    const LEAKS =
      /Max|Pro\b|Team|personal|per-user|subscription|teammate|suggest a message|hand this thread/;

    it.effect(
      "hold every host to commercial credentials, the owner's own environment included",
      () =>
        Effect.gen(function* () {
          const h = harness(ENVIRONMENT_API_KEY_TURN_POLICY);
          const gate = turnGateFor(h.guard);
          h.state.caller = REMOTE_MCP_CALLER;
          const expectRefused = Effect.gen(function* () {
            for (const exit of [
              yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit),
              yield* gate.checkTarget({ threadId: THREAD }).pipe(Effect.exit),
              yield* h.turn(),
            ]) {
              const failure = rejection(exit);
              assert.strictEqual(failure.reason, "personal-oauth");
              assert.match(failure.message, /can't run turns for external clients/);
              assert.notMatch(failure.message, LEAKS);
            }
          });

          h.claudeLogin("max", 1);
          yield* expectRefused;
          yield* h.link("workspace_acme:user_owner");
          yield* expectRefused;
          yield* h.link(WORKSPACE_LINK);
          yield* h.mint({ thumbprint: "owner-key", ownerUserId: OWNER, callerUserId: OWNER });
          yield* expectRefused;
          // A key used from this machine is still a headless key.
          h.state.caller = { session: { subject: "mcp-client" }, isLoopback: true };
          yield* expectRefused;

          h.useApiKey("sk-ant-1");
          assert.isTrue(
            Exit.isSuccess(yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit)),
          );
          assert.isTrue(
            Exit.isSuccess(yield* gate.checkTarget({ threadId: THREAD }).pipe(Effect.exit)),
          );
          assert.isTrue(Exit.isSuccess(yield* h.turn()));
        }),
    );

    it.effect("recycle a session the owner opened on a login, and refuse a mid-session login", () =>
      Effect.gen(function* () {
        const h = harness(ENVIRONMENT_API_KEY_TURN_POLICY);
        h.state.caller = REMOTE_MCP_CALLER;
        yield* h.link("workspace_acme:user_owner");
        // An `all-threads` key sends into a thread the owner was running on their own login.
        h.claudeLogin("max", 1);
        h.state.live = [{ id: SESSION, createdAtMs: -1 }];
        assert.strictEqual(rejection(yield* h.turn()).reason, "personal-oauth");
        assert.deepEqual(h.state.released, []);

        h.useApiKey("sk-ant-1");
        assert.isTrue(Exit.isSuccess(yield* h.turn()));
        assert.deepEqual(h.state.released, [SESSION]);

        const next = ProviderSessionId.make("session-2");
        h.state.live = [{ id: next, createdAtMs: 1 }];
        assert.isTrue(Exit.isSuccess(yield* h.turn()));
        h.claudeLogin("pro", 5);
        assert.strictEqual(rejection(yield* h.turn()).reason, "personal-oauth");
      }),
    );

    it.effect("report every instance against the rule for the operator configuring a key", () =>
      Effect.gen(function* () {
        const h = harness();
        yield* h.link("workspace_acme:user_owner");
        h.claudeLogin("max", 1);
        assert.isFalse((yield* h.guard.eligibility()).restricted);

        const personal = yield* h.guard.eligibility({ commercialOnly: true });
        assert.isTrue(personal.restricted);
        assert.strictEqual(personal.accessScope, "personal");
        assert.deepInclude(personal.providers[0], { allowed: false, reason: "personal-oauth" });
        const message = personal.providers[0]?.message ?? "";
        assert.match(message, /^Claude is signed in with a personal Claude Max login\./);
        assert.include(message, "Environment API keys require a usage-billed credential");
        assert.notMatch(message, /shared environment|teammate|suggest a message|hand this thread/);
        assert.strictEqual(yield* h.guard.commercialDenial(CLAUDE), message);

        h.claudeLogin("team", 2);
        const seat = yield* h.guard.eligibility({ commercialOnly: true });
        assert.match(seat.providers[0]?.message ?? "", /per-user Claude Team login/);

        for (const configure of [
          () => h.useApiKey("sk-ant-1"),
          () => {
            delete h.environment.ANTHROPIC_API_KEY;
            h.environment.CLAUDE_CODE_USE_BEDROCK = "1";
          },
          () => {
            delete h.environment.CLAUDE_CODE_USE_BEDROCK;
            h.environment.CLAUDE_CODE_USE_VERTEX = "1";
          },
        ]) {
          configure();
          const result = yield* h.guard.eligibility({ commercialOnly: true });
          assert.isTrue(result.restricted);
          assert.deepEqual(result.providers, [
            { instanceId: CLAUDE, driver: ProviderDriverKind.make("claudeAgent"), allowed: true },
          ]);
          assert.isUndefined(yield* h.guard.commercialDenial(CLAUDE));
        }
      }),
    );
  });

  it.effect(
    "tells interactive outside clients on a Shared link what is needed, without the plan",
    () =>
      Effect.gen(function* () {
        const h = harness(EXTERNAL_TURN_POLICY);
        const gate = turnGateFor(h.guard);
        yield* h.link(WORKSPACE_LINK);
        yield* h.mint({ thumbprint: "owner-key", ownerUserId: OWNER, callerUserId: OWNER });
        h.state.caller = REMOTE_MCP_CALLER;
        h.claudeLogin("max", 1);
        const failure = rejection(
          yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit),
        );
        assert.strictEqual(failure.reason, "personal-oauth");
        assert.strictEqual(
          failure.message,
          "This environment's Claude credential can't run turns for external clients, which need an Anthropic Console API key, Amazon Bedrock, or Google Vertex AI. Ask the environment owner to connect one.",
        );

        // On a Personal host, interactive grants keep using the owner's login.
        yield* h.link("workspace_acme:user_owner");
        assert.isTrue(
          Exit.isSuccess(yield* gate.checkTarget({ instanceId: CLAUDE }).pipe(Effect.exit)),
        );
      }),
  );

  it("targets message-based question answers and metadata continuations, not approvals or declines", () => {
    const commandId = CommandId.make("cmd-1");
    const codex = ProviderInstanceId.make("codex");
    assert.isNull(
      turnStartTarget({
        type: "runtime-request.respond",
        commandId,
        threadId: THREAD,
        requestId: "req-1" as never,
        decision: "accept",
      } as OrchestrationV2Command),
    );
    assert.isNull(
      turnStartTarget({
        type: "runtime-request.respond",
        commandId,
        threadId: THREAD,
        requestId: "req-1" as never,
        decision: "decline",
        answers: { q1: "yes" },
      } as OrchestrationV2Command),
    );
    assert.deepEqual(
      turnStartTarget({
        type: "runtime-request.respond",
        commandId,
        threadId: THREAD,
        requestId: "req-1" as never,
        answers: { q1: "yes" },
      } as OrchestrationV2Command),
      { threadId: THREAD },
    );
    assert.deepEqual(
      turnStartTarget({
        type: "runtime-request.respond",
        commandId,
        threadId: THREAD,
        requestId: "req-1" as never,
        answers: { q1: "yes" },
        modelSelection: { instanceId: codex, model: "gpt-5" },
      } as OrchestrationV2Command),
      { threadId: THREAD, instanceId: codex },
    );
    assert.isNull(
      turnStartTarget({
        type: "thread.metadata.update",
        commandId,
        threadId: THREAD,
        title: "Renamed",
      } as OrchestrationV2Command),
    );
    assert.deepEqual(
      turnStartTarget({
        type: "thread.metadata.update",
        commandId,
        threadId: THREAD,
        continuation: { messageId: "msg-1" as never, text: "continue" },
      } as OrchestrationV2Command),
      { threadId: THREAD },
    );
  });
});
