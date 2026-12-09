import type {
  OrchestrationV2ServerCommand,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { FideProviderTurnRejectedError } from "./providerTurnGuard.ts";

/** A thread's current provider, or the provider a new thread starts on. */
export type FideTurnTarget =
  | { readonly threadId: ThreadId }
  | { readonly instanceId: ProviderInstanceId };

export interface FideTurnGateShape {
  /** Rejects a command that would start a turn the caller may not run. */
  readonly checkCommand: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<void, FideProviderTurnRejectedError>;
  /** Rejects a target whose turns the caller may not run, such as a schedule they enable. */
  readonly checkTarget: (
    target: FideTurnTarget,
  ) => Effect.Effect<void, FideProviderTurnRejectedError>;
}

/** No outside caller to check: a `Personal`, local, or loopback caller, or the server itself. */
export const UNRESTRICTED_TURN_GATE: FideTurnGateShape = {
  checkCommand: () => Effect.void,
  checkTarget: () => Effect.void,
};

/**
 * The eligibility check for whoever caused the current work. WebSocket handlers and outside
 * `/mcp` clients provide it; thread management reads it where turns and schedules are created.
 * Work the server starts itself (scheduled runs, agents in a thread) has no outside caller.
 */
export class FideTurnGate extends Context.Reference<FideTurnGateShape>(
  "t3/fide/turnGate/FideTurnGate",
  { defaultValue: () => UNRESTRICTED_TURN_GATE },
) {}
