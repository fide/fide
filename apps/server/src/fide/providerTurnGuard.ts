import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  type FideProviderEligibility,
  type FideProviderEligibilityInput,
  type FideProviderEligibilityResult,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2Command,
  type OrchestrationV2ServerCommand,
  OrchestrationV2ThreadLaunchError,
  type OrchestrationV2ThreadLaunchInput,
  type ProviderDriverKind,
  type ProviderInstanceEnvironment,
  type ProviderInstanceId,
  type ProviderSessionId,
  ProviderSetupError,
  type ThreadId,
} from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { readCallerContext, type FideCaller } from "./linkIdentity.ts";
import type { FideTurnGateShape } from "./turnGate.ts";
import {
  createProviderAuthInspector,
  evaluateProviderEligibility,
  providerEligibilityExemption,
  UNKNOWN_AUTH_METHOD,
  verifyWarmSessionCredential,
  type InspectProviderAuthInput,
  type ProviderAuthInspector,
  type ProviderAuthSnapshot,
  type ProviderBlockReason,
  type ProviderDenialAudience,
  type ProviderEligibilityContext,
  type ProviderEligibilityDecision,
} from "./providerEligibility.ts";

export class FideProviderTurnRejectedError extends Schema.TaggedError<FideProviderTurnRejectedError>()(
  "FideProviderTurnRejectedError",
  {
    /** Shown to the caller as is. */
    message: Schema.String,
    reason: Schema.Literals([
      "personal-oauth",
      "seat-oauth",
      "oauth-unknown-plan",
      "unknown-auth",
      "unsupported-provider",
      "session-busy",
      "unverifiable",
    ]),
  },
) {}

/** A server read the guard depends on failed; non-exempt callers are blocked when it does. */
export class FideProviderGuardDependencyError extends Schema.TaggedError<FideProviderGuardDependencyError>()(
  "FideProviderGuardDependencyError",
  { operation: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

const dependencyError = (operation: string) => (cause: unknown) =>
  new FideProviderGuardDependencyError({ operation, cause });

const UNVERIFIABLE_MESSAGES: Record<ProviderDenialAudience, string> = {
  teammate:
    "Fide couldn't check this shared environment's provider credentials, so it can't run turns for teammates right now. Try again, or hand this thread off to your own environment.",
  operator: "Fide couldn't check this environment's provider credentials. Try again.",
  external:
    "Fide couldn't check this environment's provider credentials, so it can't run this turn right now. Try again later.",
};
const OAUTH_SIGNIN_RESTRICTED_MESSAGE =
  "Only the environment owner can sign in with a subscription on this shared environment. Use a usage-billed credential (API key, Amazon Bedrock, or Google Vertex AI) instead.";

const SESSION_BUSY_MESSAGE =
  "This thread's provider credentials changed while a turn is running. Send again when the turn finishes.";

/**
 * The credential each live provider session started with. A session the guard has not seen open
 * adopts the snapshot checked just before it, if it opened after that check; any other unseen
 * session is treated as holding an unknown credential and recycled.
 */
export function createWarmSessionCredentials() {
  const recorded = new Map<string, ProviderAuthSnapshot>();
  const expected = new Map<string, { snapshot: ProviderAuthSnapshot; checkedAtMs: number }>();
  const expectedKey = (threadId: string, instanceId: string) => `${threadId}\0${instanceId}`;
  return {
    recordedFor(session: {
      readonly id: string;
      readonly threadId: string;
      readonly instanceId: string;
      readonly createdAtMs: number;
    }): ProviderAuthSnapshot | undefined {
      const known = recorded.get(session.id);
      if (known !== undefined) return known;
      const pending = expected.get(expectedKey(session.threadId, session.instanceId));
      if (pending === undefined || session.createdAtMs < pending.checkedAtMs) return undefined;
      recorded.set(session.id, pending.snapshot);
      return pending.snapshot;
    },
    forget(sessionId: string) {
      recorded.delete(sessionId);
    },
    expect(threadId: string, instanceId: string, snapshot: ProviderAuthSnapshot, atMs: number) {
      expected.set(expectedKey(threadId, instanceId), { snapshot, checkedAtMs: atMs });
    },
  };
}

export type WarmSessionCredentials = ReturnType<typeof createWarmSessionCredentials>;

/** Server-lifetime state: the cached credential inspector and what each warm session holds. */
export class FideProviderCredentials extends Context.Service<
  FideProviderCredentials,
  {
    readonly inspector: ProviderAuthInspector;
    readonly sessions: WarmSessionCredentials;
  }
>()("t3/fide/providerTurnGuard/FideProviderCredentials") {
  static readonly layer = Layer.sync(FideProviderCredentials, () => ({
    inspector: createProviderAuthInspector(),
    sessions: createWarmSessionCredentials(),
  }));
}

export interface ProviderAuthTarget {
  readonly provider: string;
  readonly input: InspectProviderAuthInput;
}

export interface LiveProviderSession {
  readonly id: ProviderSessionId;
  readonly createdAtMs: number;
}

/** What the guard needs from the server; failures of any of them block non-exempt callers. */
export interface ProviderTurnGuardDeps {
  readonly readContext: Effect.Effect<ProviderEligibilityContext, FideProviderGuardDependencyError>;
  readonly listInstances: Effect.Effect<
    ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly driver: ProviderDriverKind }>,
    FideProviderGuardDependencyError
  >;
  readonly resolveAuthTarget: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<ProviderAuthTarget, FideProviderGuardDependencyError>;
  readonly threadState: (threadId: ThreadId) => Effect.Effect<
    {
      readonly instanceId: ProviderInstanceId;
      readonly liveSessions: (
        instanceId: ProviderInstanceId,
      ) => Effect.Effect<ReadonlyArray<LiveProviderSession>, FideProviderGuardDependencyError>;
    },
    FideProviderGuardDependencyError
  >;
  /** Ends the session unless a turn is running on it; succeeds with whether it ended. */
  readonly releaseIdle: (
    sessionId: ProviderSessionId,
  ) => Effect.Effect<boolean, FideProviderGuardDependencyError>;
  readonly credentials: FideProviderCredentials["Service"];
  /** Applied to every turn check; unset holds callers to the `Shared` environment rules only. */
  readonly policy?: ProviderTurnPolicy | undefined;
}

/** How a guard judges the turns its caller starts, layered over the caller's own context. */
export type ProviderTurnPolicy = Pick<ProviderEligibilityContext, "requireCommercial" | "audience">;

/** Outside `/mcp` and A2A OAuth clients and peer links: `Shared` environment rules. */
export const EXTERNAL_TURN_POLICY: ProviderTurnPolicy = { audience: "external" };

/** Environment API keys: usage-billed credentials only, on every environment. */
export const ENVIRONMENT_API_KEY_TURN_POLICY: ProviderTurnPolicy = {
  requireCommercial: true,
  audience: "external",
};

/** Configuring an Environment API key: the same rule, explained to its operator. */
const OPERATOR_COMMERCIAL_POLICY: ProviderTurnPolicy = {
  requireCommercial: true,
  audience: "operator",
};

interface InstanceEvaluation {
  readonly snapshot: ProviderAuthSnapshot | null;
  readonly decision: ProviderEligibilityDecision;
}

/**
 * Where a command starts a turn: an existing thread (on `instanceId` when the command switches
 * to it), or a new thread on `instanceId`. Null when it starts none.
 */
export type TurnStartTarget =
  | { readonly threadId: ThreadId; readonly instanceId?: ProviderInstanceId }
  | { readonly newThreadInstanceId: ProviderInstanceId };

export function turnStartTarget(command: OrchestrationV2ServerCommand): TurnStartTarget | null {
  switch (command.type) {
    case "message.dispatch":
      return command.modelSelection === undefined
        ? { threadId: command.threadId }
        : { threadId: command.threadId, instanceId: command.modelSelection.instanceId };
    case "queued-run.start":
    case "queue.resume":
    case "prepared-run.retry":
    case "queued-message.promote-to-steer":
      return { threadId: command.threadId };
    case "runtime-request.respond":
      if (
        command.answers === undefined ||
        command.decision === "decline" ||
        command.decision === "cancel"
      ) {
        return null;
      }
      return command.modelSelection === undefined
        ? { threadId: command.threadId }
        : { threadId: command.threadId, instanceId: command.modelSelection.instanceId };
    case "thread.metadata.update":
      return command.continuation !== undefined ? { threadId: command.threadId } : null;
    case "delegated_task.request":
      return { newThreadInstanceId: command.modelSelection.instanceId };
    default:
      return null;
  }
}

function checkCommandTurn(guard: ProviderTurnGuard, command: OrchestrationV2ServerCommand) {
  const target = turnStartTarget(command);
  if (target === null) return Effect.void;
  return "newThreadInstanceId" in target
    ? guard.checkInstance(target.newThreadInstanceId)
    : guard.checkTurn(target);
}

/** ws.ts runs this before a client command reaches the orchestrator. */
export function guardTurnCommand(guard: ProviderTurnGuard, command: OrchestrationV2Command) {
  return checkCommandTurn(guard, command).pipe(
    Effect.mapError(
      (error) =>
        new OrchestrationV2DispatchCommandError({
          commandId: command.commandId,
          commandType: command.type,
          message: error.message,
          detail: error.message,
        }),
    ),
  );
}

/** ws.ts runs this before a launch whose first message would start a turn. */
export function guardLaunchTurn(
  guard: ProviderTurnGuard,
  input: Pick<
    OrchestrationV2ThreadLaunchInput,
    "commandId" | "projectId" | "modelSelection" | "initialMessage"
  >,
) {
  if (input.initialMessage === undefined) return Effect.void;
  return guard.checkInstance(input.modelSelection.instanceId).pipe(
    Effect.mapError(
      (cause) =>
        new OrchestrationV2ThreadLaunchError({
          commandId: input.commandId,
          projectId: input.projectId,
          message: cause.message,
          cause,
        }),
    ),
  );
}

/** The `FideTurnGate` a connection provides around the work it starts. */
export function turnGateFor(guard: ProviderTurnGuard): FideTurnGateShape {
  return {
    checkCommand: (command) => checkCommandTurn(guard, command),
    checkTarget: (target) =>
      "threadId" in target
        ? guard.checkThread(target.threadId)
        : guard.checkInstance(target.instanceId),
  };
}

/**
 * An outside `/mcp` client or peer link. Nothing proves which workspace member it acts for, and
 * a tunnel delivers it on loopback, so on a `Shared` link it is never the owner.
 */
export const REMOTE_MCP_CALLER: FideCaller = {
  session: { subject: "mcp-client" },
  isLoopback: false,
};

function rejected(reason: ProviderBlockReason | "session-busy" | "unverifiable", message: string) {
  return new FideProviderTurnRejectedError({ reason, message });
}

export function makeProviderTurnGuard(deps: ProviderTurnGuardDeps) {
  const { credentials } = deps;
  const policy = deps.policy ?? {};
  const unverifiableMessage = UNVERIFIABLE_MESSAGES[policy.audience ?? "teammate"];

  const evaluateInstance = Effect.fn("fide.providerTurnGuard.evaluateInstance")(function* (
    context: ProviderEligibilityContext,
    instanceId: ProviderInstanceId,
    fallbackProvider: string,
  ) {
    // A target that can't be resolved or inspected reads as unknown auth, which blocks.
    const target = yield* deps.resolveAuthTarget(instanceId).pipe(Effect.option);
    const provider = target._tag === "Some" ? target.value.provider : fallbackProvider;
    const snapshot =
      target._tag === "Some"
        ? yield* Effect.tryPromise({
            try: () => credentials.inspector.inspect(target.value.input),
            catch: dependencyError("inspect-provider-auth"),
          }).pipe(Effect.orElseSucceed(() => null))
        : null;
    const decision = evaluateProviderEligibility({
      ...context,
      provider,
      authStatus: snapshot?.status ?? { provider, method: UNKNOWN_AUTH_METHOD },
    });
    return { snapshot, decision } satisfies InstanceEvaluation;
  });

  const rejectBlocked = Effect.fn("fide.providerTurnGuard.rejectBlocked")(function* (
    context: ProviderEligibilityContext,
    instanceId: ProviderInstanceId,
  ) {
    const { decision } = yield* evaluateInstance(context, instanceId, instanceId);
    if (!decision.allowed) return yield* rejected(decision.reason, decision.message);
  });

  const readGuardedContext = deps.readContext.pipe(
    Effect.map((context): ProviderEligibilityContext => ({ ...context, ...policy })),
    Effect.mapError(() => rejected("unverifiable", unverifiableMessage)),
  );
  const unverifiable = () => rejected("unverifiable", unverifiableMessage);

  /** Whether the caller may run turns on `instanceId` in a thread that has no sessions yet. */
  const checkInstance = Effect.fn("fide.providerTurnGuard.checkInstance")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const context = yield* readGuardedContext;
    if (providerEligibilityExemption(context) !== null) return;
    yield* rejectBlocked(context, instanceId);
  });

  /** Whether the caller may run turns on the thread's current provider; touches no session. */
  const checkThread = Effect.fn("fide.providerTurnGuard.checkThread")(function* (
    threadId: ThreadId,
  ) {
    const context = yield* readGuardedContext;
    if (providerEligibilityExemption(context) !== null) return;
    const thread = yield* deps.threadState(threadId).pipe(Effect.mapError(unverifiable));
    yield* rejectBlocked(context, thread.instanceId);
  });

  /**
   * Run before a non-exempt caller's turn reaches the provider. Rejects a blocked credential,
   * and recycles a warm session whose credential is unknown or changed since it started.
   */
  const checkTurn = Effect.fn("fide.providerTurnGuard.checkTurn")(function* (input: {
    readonly threadId: ThreadId;
    readonly instanceId?: ProviderInstanceId;
  }) {
    const context = yield* readGuardedContext;
    if (providerEligibilityExemption(context) !== null) return;

    const thread = yield* deps.threadState(input.threadId).pipe(Effect.mapError(unverifiable));
    const instanceId = input.instanceId ?? thread.instanceId;
    const { snapshot, decision } = yield* evaluateInstance(context, instanceId, instanceId);
    if (!decision.allowed) return yield* rejected(decision.reason, decision.message);
    if (snapshot === null) return yield* unverifiable();

    const live = yield* thread.liveSessions(instanceId).pipe(Effect.mapError(unverifiable));
    for (const session of live) {
      const recorded = credentials.sessions.recordedFor({
        id: session.id,
        threadId: input.threadId,
        instanceId,
        createdAtMs: session.createdAtMs,
      });
      const verdict =
        recorded === undefined
          ? ({ action: "recycle", reason: "credential-changed" } as const)
          : verifyWarmSessionCredential({ ...context, recorded, current: snapshot });
      if (verdict.action === "reuse") continue;
      if (verdict.action === "reject") {
        return yield* rejected(verdict.decision.reason, verdict.decision.message);
      }
      const released = yield* deps.releaseIdle(session.id).pipe(Effect.mapError(unverifiable));
      if (!released) return yield* rejected("session-busy", SESSION_BUSY_MESSAGE);
      credentials.sessions.forget(session.id);
    }
    const now = yield* DateTime.now;
    credentials.sessions.expect(input.threadId, instanceId, snapshot, now.epochMilliseconds);
  });

  /**
   * The caller's view for the web client: whether it is restricted, and each provider's verdict.
   * `commercialOnly` judges every instance as an Environment API key would use it.
   */
  const eligibility = Effect.fn("fide.providerTurnGuard.eligibility")(function* (
    input: FideProviderEligibilityInput = {},
  ) {
    const callerContext = yield* deps.readContext;
    const context: ProviderEligibilityContext =
      input.commercialOnly === true
        ? { ...callerContext, ...OPERATOR_COMMERCIAL_POLICY }
        : callerContext;
    const restricted = providerEligibilityExemption(context) === null;
    const instances = yield* deps.listInstances;
    const providers: Array<FideProviderEligibility> = [];
    for (const instance of instances) {
      if (!restricted) {
        providers.push({ instanceId: instance.instanceId, driver: instance.driver, allowed: true });
        continue;
      }
      const { decision } = yield* evaluateInstance(context, instance.instanceId, instance.driver);
      providers.push(
        decision.allowed
          ? { instanceId: instance.instanceId, driver: instance.driver, allowed: true }
          : {
              instanceId: instance.instanceId,
              driver: instance.driver,
              allowed: false,
              reason: decision.reason,
              message: decision.message,
            },
      );
    }
    return {
      accessScope: context.accessScope,
      restricted,
      hasOwner: context.ownerUserId !== null,
      callerUserId: context.callerUserId ?? (context.isLoopback ? context.ownerUserId : null),
      providers,
    } satisfies FideProviderEligibilityResult;
  });

  /** Why an Environment API key can't run turns on `instanceId`, worded for its operator. */
  const commercialDenial = Effect.fn("fide.providerTurnGuard.commercialDenial")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const callerContext = yield* deps.readContext;
    const { decision } = yield* evaluateInstance(
      { ...callerContext, ...OPERATOR_COMMERCIAL_POLICY },
      instanceId,
      instanceId,
    );
    return decision.allowed ? undefined : decision.message;
  });

  /**
   * Enforces owner-only subscription sign-in on `Shared` environments; commercial credential setup
   * (Codex `apiKey`, Antigravity `gemini-api-key`/`agent-platform`) stays allowed.
   */
  const checkProviderAuth = Effect.fn("fide.providerTurnGuard.checkProviderAuth")(
    function* (input: {
      readonly instanceId: ProviderInstanceId;
      readonly operation: string;
      readonly methodId?: string | undefined;
      readonly credentialResponseOnly?: boolean | undefined;
      readonly alwaysBlockForNonOwner?: boolean | undefined;
    }) {
      const context = yield* deps.readContext.pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("Fide provider auth guard check failed", { cause }),
        ),
        Effect.mapError(
          () =>
            new ProviderSetupError({
              instanceId: input.instanceId,
              operation: input.operation,
              detail: UNVERIFIABLE_MESSAGES.teammate,
            }),
        ),
      );
      if (providerEligibilityExemption(context) !== null) return;
      const deny = () =>
        new ProviderSetupError({
          instanceId: input.instanceId,
          operation: input.operation,
          detail: OAUTH_SIGNIN_RESTRICTED_MESSAGE,
        });
      if (input.alwaysBlockForNonOwner) return yield* deny();
      if (input.credentialResponseOnly) return;
      const target = yield* deps.resolveAuthTarget(input.instanceId).pipe(Effect.option);
      if (target._tag === "None") return yield* deny();
      const { provider, input: authInput } = target.value;
      const allowedCredentialFlow =
        (provider === "codex" && input.methodId === "apiKey") ||
        (provider === "antigravity" &&
          (authInput.configuredAuthMethod === "gemini-api-key" ||
            authInput.configuredAuthMethod === "agent-platform"));
      if (!allowedCredentialFlow) return yield* deny();
    },
  );

  return {
    checkTurn,
    checkInstance,
    checkThread,
    checkProviderAuth,
    eligibility,
    commercialDenial,
    readContext: deps.readContext,
  };
}

export type ProviderTurnGuard = ReturnType<typeof makeProviderTurnGuard>;

const decodeClaudeSettings = Schema.decodeUnknownEffect(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownEffect(CodexSettings);
const decodeAntigravitySettings = Schema.decodeUnknownEffect(AntigravitySettings);

/**
 * Secret references are resolved only inside the provider registry. A stand-in keeps the
 * variable present, which is what identifies the credential, and changes with the reference.
 */
function withSecretStandIns(
  environment: ProviderInstanceEnvironment | undefined,
): ProviderInstanceEnvironment | undefined {
  return environment?.map((variable) =>
    typeof variable.value === "string"
      ? variable
      : { ...variable, value: `secret-reference:${JSON.stringify(variable.value)}` },
  );
}

/** The environment and home a provider instance's sessions run with, as its driver builds them. */
export const resolveProviderAuthTarget = Effect.fn("fide.providerTurnGuard.resolveAuthTarget")(
  function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly instanceEnvironment: ProviderInstanceEnvironment | undefined;
    readonly config: unknown;
  }): Effect.fn.Return<ProviderAuthTarget, Schema.SchemaError, Path.Path> {
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const environment: NodeJS.ProcessEnv = {
      ...(yield* mergeProviderInstanceEnvironment(
        withSecretStandIns(input.instanceEnvironment),
        yield* HostProcess.Environment,
      )),
    };
    const config = input.config ?? {};
    let configuredAuthMethod: string | undefined;
    switch (input.driver) {
      case "claudeAgent": {
        const settings = yield* decodeClaudeSettings(config);
        // Match `makeClaudeEnvironment`: leave `CLAUDE_CONFIG_DIR` unset when `homePath` is empty
        // so Claude's `~/.claude.json` (used for `primaryApiKey`) resolves from `homeDirectory`.
        if (settings.homePath.trim().length > 0) {
          environment.CLAUDE_CONFIG_DIR = yield* resolveClaudeHomePath(settings, environment);
        }
        break;
      }
      case "codex": {
        const settings = yield* decodeCodexSettings(config);
        const inheritedHome = environment.CODEX_HOME?.trim();
        const layout = yield* resolveCodexHomeLayout(
          !settings.homePath.trim() && inheritedHome
            ? { ...settings, homePath: inheritedHome }
            : settings,
        );
        environment.CODEX_HOME = layout.effectiveHomePath ?? layout.sharedHomePath;
        break;
      }
      case "antigravity":
        configuredAuthMethod = (yield* decodeAntigravitySettings(config)).authMethod;
        break;
    }
    return {
      provider: input.driver,
      input: {
        provider: input.driver,
        environment,
        homeDirectory,
        ...(configuredAuthMethod === undefined ? {} : { configuredAuthMethod }),
      },
    };
  },
);

/** Builds the guard for one connection from the services the WebSocket RPC layer holds. */
export const makeConnectionProviderTurnGuard = Effect.fn("fide.makeConnectionProviderTurnGuard")(
  function* (caller: FideCaller, policy?: ProviderTurnPolicy) {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const sessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const credentials = yield* FideProviderCredentials;
    const context = yield* Effect.context<Path.Path>();

    return makeProviderTurnGuard({
      credentials,
      policy,
      readContext: readCallerContext(secrets, caller).pipe(
        Effect.mapError(dependencyError("read-caller-context")),
      ),
      listInstances: registry.listInstances.pipe(
        Effect.map((instances) =>
          instances
            .filter((instance) => instance.enabled)
            .map((instance) => ({ instanceId: instance.instanceId, driver: instance.driverKind })),
        ),
      ),
      resolveAuthTarget: Effect.fn("fide.providerTurnGuard.resolveInstanceAuthTarget")(function* (
        instanceId: ProviderInstanceId,
      ) {
        const instance = yield* registry.getInstance(instanceId);
        if (instance === undefined) {
          return yield* new FideProviderGuardDependencyError({
            operation: `resolve-provider-instance:${instanceId}`,
          });
        }
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError(dependencyError("read-settings")),
        );
        const entry = Object.hasOwn(settings.providerInstances, instanceId)
          ? settings.providerInstances[instanceId]
          : undefined;
        return yield* resolveProviderAuthTarget({
          instanceId,
          driver: instance.driverKind,
          instanceEnvironment: entry?.environment,
          config: entry?.config,
        }).pipe(Effect.mapError(dependencyError("decode-provider-settings")));
      }, Effect.provide(context)),
      threadState: (threadId) =>
        threads.getThreadRecords(threadId, ["providerSessions"]).pipe(
          Effect.mapError(dependencyError("read-thread")),
          Effect.map((records) => ({
            instanceId: records.thread.modelSelection.instanceId,
            liveSessions: (instanceId: ProviderInstanceId) =>
              Effect.filter(
                records.providerSessions.filter(
                  (session) => session.providerInstanceId === instanceId,
                ),
                (session) => sessionManager.isLive(session.id),
              ).pipe(
                Effect.map((sessions) =>
                  sessions.map((session) => ({
                    id: session.id,
                    createdAtMs: session.createdAt.epochMilliseconds,
                  })),
                ),
              ),
          })),
        ),
      releaseIdle: (providerSessionId) =>
        sessionManager
          .releaseUnlessBusy({
            providerSessionId,
            ownProviderThreadIds: [],
            throughRunOrdinal: 0,
            reason: "manual_shutdown",
            detail: "Fide recycled the session because its provider credential changed.",
          })
          .pipe(Effect.mapError(dependencyError("release-provider-session"))),
    });
  },
);

/**
 * The gate for interactive outside clients (`/mcp` and A2A OAuth grants) and peer links, which
 * carry no workspace identity.
 */
export class FideRemoteMcpTurnGate extends Context.Service<
  FideRemoteMcpTurnGate,
  FideTurnGateShape
>()("t3/fide/providerTurnGuard/FideRemoteMcpTurnGate") {
  static readonly layer = Layer.effect(
    FideRemoteMcpTurnGate,
    makeConnectionProviderTurnGuard(REMOTE_MCP_CALLER, EXTERNAL_TURN_POLICY).pipe(
      Effect.map(turnGateFor),
    ),
  ).pipe(Layer.provide(FideProviderCredentials.layer));
}

/**
 * The gate for Environment API keys on `/mcp`, A2A, and the Client API. Fide can't tell who sits
 * behind a headless key, so its turns need usage-billed credentials on every environment.
 */
export class FideCommercialTurnGate extends Context.Service<
  FideCommercialTurnGate,
  FideTurnGateShape
>()("t3/fide/providerTurnGuard/FideCommercialTurnGate") {
  static readonly layer = Layer.effect(
    FideCommercialTurnGate,
    makeConnectionProviderTurnGuard(REMOTE_MCP_CALLER, ENVIRONMENT_API_KEY_TURN_POLICY).pipe(
      Effect.map(turnGateFor),
    ),
  ).pipe(Layer.provide(FideProviderCredentials.layer));
}
