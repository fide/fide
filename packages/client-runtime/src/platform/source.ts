import type { EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import type { PlatformConnectionRegistration } from "../connection/catalog.ts";
import type { ConnectionPersistenceError } from "./persistence.ts";

export interface PlatformConnectionHooks {
  /**
   * Optional removal hook for a platform-managed environment. Returning `true`
   * indicates the platform source handled the removal; `false` falls through to
   * `PlatformEnvironmentRemovalError`.
   */
  readonly onRemove?: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<boolean, ConnectionPersistenceError>;
  readonly onSetEnabled?: (
    environmentId: EnvironmentId,
    enabled: boolean,
  ) => Effect.Effect<void, ConnectionPersistenceError>;
}

export class PlatformConnectionSource extends Context.Service<
  PlatformConnectionSource,
  {
    // Each emission is the full current set of platform-managed environments
    // (the primary local environment plus any desktop-local backends running
    // alongside it).
    readonly registrations: Stream.Stream<ReadonlyArray<PlatformConnectionRegistration>>;
    readonly hooks?: PlatformConnectionHooks;
  }
>()("@t3tools/client-runtime/platform/source/PlatformConnectionSource") {}
