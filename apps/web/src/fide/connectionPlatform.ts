import type { PlatformConnectionRegistration } from "@t3tools/client-runtime/connection";
import {
  ConnectionPersistenceError,
  PlatformConnectionSource,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ConnectionPlatform from "~/connection/platform";
import { cloudConnections } from "./cloudConnectionState";

const disconnectCloudConnection = (
  environmentId: string,
  operation: "remove-connection" | "set-connection-enabled",
) =>
  Effect.tryPromise({
    // Removing a sandbox takes it out of the user's workspace; turning it off only hides it here.
    try: () =>
      cloudConnections.disconnect(
        environmentId,
        operation === "remove-connection" ? "everywhere" : "this-device",
      ),
    catch: (cause) =>
      new ConnectionPersistenceError({
        operation,
        message: cause instanceof Error ? cause.message : "Could not forget the cloud connection.",
      }),
  });

const layerCloudConnectionSource = Layer.effect(
  PlatformConnectionSource.PlatformConnectionSource,
  Effect.gen(function* () {
    const local = yield* PlatformConnectionSource.PlatformConnectionSource;
    return PlatformConnectionSource.PlatformConnectionSource.of({
      // The hosted app's local source never emits, and combining waits for both sides.
      registrations: cloudConnections.withLocalConnections(
        Stream.concat(
          Stream.succeed<ReadonlyArray<PlatformConnectionRegistration>>([]),
          local.registrations,
        ),
      ),
      hooks: {
        onRemove: Effect.fn("onRemove")(function* (environmentId) {
          if (yield* disconnectCloudConnection(environmentId, "remove-connection")) {
            return true;
          }
          return local.hooks?.onRemove !== undefined
            ? yield* local.hooks.onRemove(environmentId)
            : false;
        }),
        onSetEnabled: Effect.fn("onSetEnabled")(function* (environmentId, enabled) {
          if (
            !enabled &&
            (yield* disconnectCloudConnection(environmentId, "set-connection-enabled"))
          ) {
            return;
          }
          if (local.hooks?.onSetEnabled !== undefined) {
            yield* local.hooks.onSetEnabled(environmentId, enabled);
          }
        }),
      },
    });
  }),
);

/** T3 Code's connection platform, with Fide cloud environments added to its platform source. */
export const layer: typeof ConnectionPlatform.layer = Layer.mergeAll(
  ConnectionPlatform.layer,
  layerCloudConnectionSource.pipe(Layer.provide(ConnectionPlatform.layer)),
);
