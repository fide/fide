import {
  FideBuiltinToolsError,
  WS_METHODS,
  type FideBuiltinToolsConfig,
  type FideBuiltinToolsSetPolicyInput,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { builtinToolGroupsForUi } from "./BuiltinToolPolicy.ts";
import type {
  BuiltinToolPolicyStore,
  BuiltinToolPolicyStoreError,
} from "./BuiltinToolPolicyStore.ts";

const toRpcError = (error: BuiltinToolPolicyStoreError) =>
  new FideBuiltinToolsError({ message: error.problem });

const toResult = (config: FideBuiltinToolsConfig) => ({ config, groups: builtinToolGroupsForUi() });

/** Handlers for the `fide.tools.*` built-in tool policy RPCs. */
export const makeBuiltinToolPolicyRpcHandlers = (
  store: BuiltinToolPolicyStore["Service"],
  context: {
    readonly projectExists: (projectId: ProjectId) => Effect.Effect<boolean, FideBuiltinToolsError>;
  },
) => ({
  [WS_METHODS.fideToolsGetBuiltinPolicy]: Effect.fn("BuiltinToolPolicyRpc.get")(function* (
    _input: unknown,
  ) {
    return toResult(yield* store.get().pipe(Effect.mapError(toRpcError)));
  }),
  [WS_METHODS.fideToolsSetBuiltinPolicy]: Effect.fn("BuiltinToolPolicyRpc.set")(function* (
    input: FideBuiltinToolsSetPolicyInput,
  ) {
    if (input.projectId !== undefined && !(yield* context.projectExists(input.projectId))) {
      return yield* new FideBuiltinToolsError({
        message: `Project ${input.projectId} does not exist on this environment.`,
      });
    }
    return toResult(yield* store.set(input).pipe(Effect.mapError(toRpcError)));
  }),
});
