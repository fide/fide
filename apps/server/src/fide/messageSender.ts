import {
  type FideMessageSender,
  type OrchestrationMessageContext,
  type OrchestrationV2Command,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  providerEligibilityExemption,
  type ProviderEligibilityContext,
} from "./providerEligibility.ts";
import type { ProviderTurnGuard } from "./providerTurnGuard.ts";
import { sanitizeSuggestionAuthorName } from "./suggestions/ThreadSuggestionStore.ts";

function resolveFideSender(
  callerContext: ProviderEligibilityContext,
  requestedName: string | undefined,
): FideMessageSender {
  const isOwner = providerEligibilityExemption(callerContext) !== null;
  const userId =
    callerContext.callerUserId ?? (callerContext.isLoopback ? callerContext.ownerUserId : null);
  const raw = requestedName?.trim();
  const name = raw
    ? sanitizeSuggestionAuthorName(raw)
    : TrimmedNonEmptyString.make(isOwner ? "Owner" : "Teammate");
  return { userId, name };
}

/**
 * Stamps verified sender attribution onto a user message's context on `Shared` environments,
 * and strips any client-supplied `fideSender` on `local` / `personal` environments.
 */
export function applyFideMessageSenderToContext(
  context: OrchestrationMessageContext | undefined,
  callerContext: ProviderEligibilityContext | null,
): OrchestrationMessageContext | undefined {
  if (callerContext === null || callerContext.accessScope !== "shared") {
    if (context?.fideSender === undefined) return context;
    const { fideSender: _stripped, ...rest } = context;
    return rest.records.length === 0 && rest.guest === undefined ? undefined : rest;
  }
  const fideSender = resolveFideSender(callerContext, context?.fideSender?.name);
  return {
    ...(context ?? { version: 1 as const, records: [] }),
    fideSender,
  };
}

export function withFideMessageSender(
  guard: ProviderTurnGuard,
  command: OrchestrationV2Command,
): Effect.Effect<OrchestrationV2Command> {
  if (command.type !== "message.dispatch") return Effect.succeed(command);
  return guard.readContext.pipe(
    Effect.orElseSucceed(() => null),
    Effect.map((callerContext) => {
      const context = applyFideMessageSenderToContext(command.context, callerContext);
      if (context === command.context) return command;
      if (context === undefined) {
        const { context: _dropped, ...rest } = command;
        return rest;
      }
      return { ...command, context };
    }),
  );
}

/** Stamps a launch's first message, if it has one, the way `withFideMessageSender` does. */
export function withFideLaunchMessageSender<
  T extends {
    readonly initialMessage?:
      | { readonly context?: OrchestrationMessageContext | undefined }
      | undefined;
  },
>(guard: ProviderTurnGuard, input: T): Effect.Effect<T> {
  const initialMessage = input.initialMessage;
  if (initialMessage === undefined) return Effect.succeed(input);
  return guard.readContext.pipe(
    Effect.orElseSucceed(() => null),
    Effect.map((callerContext) => {
      const context = applyFideMessageSenderToContext(initialMessage.context, callerContext);
      if (context === initialMessage.context) return input;
      const { context: _dropped, ...rest } = initialMessage;
      return {
        ...input,
        initialMessage: context === undefined ? rest : { ...rest, context },
      } as T;
    }),
  );
}
