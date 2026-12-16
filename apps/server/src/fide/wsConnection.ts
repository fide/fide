import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import type { FideCaller } from "./linkIdentity.ts";
import {
  makeConnectionProviderTurnGuard,
  type ProviderTurnGuard,
  turnGateFor,
} from "./providerTurnGuard.ts";
import type { FideTurnGateShape } from "./turnGate.ts";

/** One WebSocket connection's caller and the provider eligibility checks that apply to it. */
export class FideWsConnection extends Context.Service<
  FideWsConnection,
  {
    readonly session: EnvironmentAuth.AuthenticatedSession;
    readonly caller: FideCaller;
    readonly turnGuard: ProviderTurnGuard;
    readonly turnGate: FideTurnGateShape;
  }
>()("t3/fide/wsConnection/FideWsConnection") {}

/** Built once per connection, so every RPC group of the socket checks the same caller. */
export const layerFideWsConnection = (
  session: EnvironmentAuth.AuthenticatedSession,
  caller: FideCaller,
) =>
  Layer.effect(
    FideWsConnection,
    Effect.gen(function* () {
      const turnGuard = yield* makeConnectionProviderTurnGuard(caller);
      return { session, caller, turnGuard, turnGate: turnGateFor(turnGuard) };
    }),
  );
