import { EnvironmentRegistry, hasRelayRoute } from "@t3tools/client-runtime/connection";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { connectionAtomRuntime } from "~/connection/runtime";
import { workspaceConnections } from "./cloudConnectionState";

/** Matches upstream `packages/client-runtime/src/connection/routes.ts` (`connectionRouteId` for `RelayConnectionTarget`). */
export const RELAY_ROUTE_ID = "relay";

/** Upstream's catalog commands, for Fide's own reconciliation, which must not write the saved list. */
export const upstreamEnvironmentCatalog = createEnvironmentCatalogAtoms(connectionAtomRuntime);

export class WorkspaceConnectionSaveError extends Schema.TaggedError<WorkspaceConnectionSaveError>()(
  "WorkspaceConnectionSaveError",
  { message: Schema.String },
) {}

const save = (run: () => Promise<void>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new WorkspaceConnectionSaveError({
        message:
          cause instanceof Error
            ? cause.message
            : "Could not save this change to your Fide workspace. Try again.",
      }),
  });

/** Whether the environment is a relay environment saved in the active Fide workspace. */
const savedRelayEntry = Effect.fn("fide.workspaceConnections.savedRelayEntry")(function* (
  environmentId: EnvironmentId,
) {
  if (workspaceConnections.current() === null) return false;
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
  return (
    entry !== undefined &&
    hasRelayRoute(entry) &&
    workspaceConnections.isSaved("relay", environmentId)
  );
});

const upstream = upstreamEnvironmentCatalog;

const withRelayHold = <A, E, R>(
  environmentId: EnvironmentId,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => workspaceConnections.hold("relay", environmentId)),
    () => effect,
    (release) => Effect.sync(release),
  );

/**
 * Reconciles a relay route against the registry's live entries, so a stale React catalog snapshot
 * right after a local command finishes cannot double-register or remove an already-gone entry.
 */
export const reconcileRegisterRelay = createRuntimeCommand(connectionAtomRuntime, {
  label: "fide:environment-catalog:reconcile-register-relay",
  execute: Effect.fn("fide.environmentCatalog.reconcileRegisterRelay")(function* (
    registration: Parameters<typeof upstream.register.run>[1],
    atoms: Parameters<typeof upstream.register.run>[0],
  ) {
    if (registration._tag === "RelayConnectionRegistration") {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const entry = (yield* SubscriptionRef.get(registry.entries)).get(
        registration.target.environmentId,
      );
      if (entry !== undefined && hasRelayRoute(entry)) return;
    }
    return yield* upstream.register.run(atoms, registration);
  }),
});

export const reconcileRemoveRelayRoute = createRuntimeCommand(connectionAtomRuntime, {
  label: "fide:environment-catalog:reconcile-remove-relay-route",
  execute: Effect.fn("fide.environmentCatalog.reconcileRemoveRelayRoute")(function* (
    environmentId: EnvironmentId,
    atoms: Parameters<typeof upstream.removeRoute.run>[0],
  ) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
    if (entry === undefined || !hasRelayRoute(entry)) return;
    return yield* upstream.removeRoute.run(atoms, { environmentId, routeId: RELAY_ROUTE_ID });
  }),
});

/**
 * Upstream's catalog, with each user action on a relay environment also saved to the active Fide
 * workspace: connecting saves it before it registers (so reconciliation never removes it),
 * removing its relay route removes it everywhere, and turning it off hides it on this device.
 * Outside a Fide workspace these are upstream's commands unchanged.
 */
export const environmentCatalog = {
  ...upstream,
  register: createRuntimeCommand(connectionAtomRuntime, {
    label: "fide:environment-catalog:register",
    execute: Effect.fn("fide.environmentCatalog.register")(function* (
      registration: Parameters<typeof upstream.register.run>[1],
      atoms: Parameters<typeof upstream.register.run>[0],
    ) {
      if (
        registration._tag === "RelayConnectionRegistration" &&
        workspaceConnections.current() !== null
      ) {
        const { environmentId, label } = registration.target;
        return yield* withRelayHold(
          environmentId,
          Effect.gen(function* () {
            yield* save(() => workspaceConnections.add("relay", environmentId, label));
            return yield* upstream.register.run(atoms, registration);
          }),
        );
      }
      return yield* upstream.register.run(atoms, registration);
    }),
  }),
  remove: createRuntimeCommand(connectionAtomRuntime, {
    label: "fide:environment-catalog:remove",
    execute: Effect.fn("fide.environmentCatalog.remove")(function* (
      environmentId: EnvironmentId,
      atoms: Parameters<typeof upstream.remove.run>[0],
    ) {
      if (yield* savedRelayEntry(environmentId)) {
        return yield* withRelayHold(
          environmentId,
          Effect.gen(function* () {
            yield* save(() => workspaceConnections.remove("relay", environmentId));
            return yield* upstream.remove.run(atoms, environmentId);
          }),
        );
      }
      return yield* upstream.remove.run(atoms, environmentId);
    }),
  }),
  removeRoute: createRuntimeCommand(connectionAtomRuntime, {
    label: "fide:environment-catalog:remove-route",
    execute: Effect.fn("fide.environmentCatalog.removeRoute")(function* (
      input: Parameters<typeof upstream.removeRoute.run>[1],
      atoms: Parameters<typeof upstream.removeRoute.run>[0],
    ) {
      if (input.routeId === RELAY_ROUTE_ID && (yield* savedRelayEntry(input.environmentId))) {
        return yield* withRelayHold(
          input.environmentId,
          Effect.gen(function* () {
            yield* save(() => workspaceConnections.remove("relay", input.environmentId));
            return yield* upstream.removeRoute.run(atoms, input);
          }),
        );
      }
      return yield* upstream.removeRoute.run(atoms, input);
    }),
  }),
  setEnabled: createRuntimeCommand(connectionAtomRuntime, {
    label: "fide:environment-catalog:set-enabled",
    execute: Effect.fn("fide.environmentCatalog.setEnabled")(function* (
      input: Parameters<typeof upstream.setEnabled.run>[1],
      atoms: Parameters<typeof upstream.setEnabled.run>[0],
    ) {
      if (yield* savedRelayEntry(input.environmentId)) {
        if (input.enabled) workspaceConnections.show("relay", input.environmentId);
        else workspaceConnections.hide("relay", input.environmentId);
      }
      return yield* upstream.setEnabled.run(atoms, input);
    }),
  }),
};
