import {
  RelayApi,
  RelayClientPrincipal,
  RelayEnvironmentAccessModeRejectedError,
  RelayEnvironmentAccessModeRejectedReason,
  RelayInternalError,
  type RelayClientEnvironmentAccessMode,
} from "@t3tools/contracts/relay";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as RelayDb from "../db.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import { relayEnvironmentLinks, relayManagedEndpointAllocations } from "../persistence/schema.ts";
import {
  FideAccessForbidden,
  accessibleUserIds,
  canManageOwner,
  mapForbiddenToAuthInvalid,
  requiresFideServer,
} from "./fideAccess.ts";

type AccessModePrincipal = Pick<
  RelayClientPrincipal["Service"],
  "userId" | "scope" | "personalUserId"
>;

export class LinkMovePersistenceError extends Schema.TaggedError<LinkMovePersistenceError>()(
  "LinkMovePersistenceError",
  {
    fromUserId: Schema.String,
    toUserId: Schema.String,
    environmentId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to move environment link '${this.environmentId}' from '${this.fromUserId}' to '${this.toUserId}'`;
  }
}

export class FideAccessModeRejected extends Schema.TaggedError<FideAccessModeRejected>()(
  "FideAccessModeRejected",
  { environmentId: Schema.String, reason: RelayEnvironmentAccessModeRejectedReason },
) {}

/**
 * Moves an active link and its managed tunnel allocation to another relay subject in place,
 * keeping the environment id, key, endpoint and hostname. `conflict` when the target subject
 * already has an active link or an allocation still awaiting teardown. Run inside a transaction.
 */
export const moveLinkToUser = Effect.fn("relay.fide.move_link_to_user")(
  function* (input: {
    readonly environmentId: string;
    readonly fromUserId: string;
    readonly toUserId: string;
    readonly ownerUserId: string;
  }) {
    yield* Effect.annotateCurrentSpan({ "relay.environment_id": input.environmentId });
    const db = yield* RelayDb.RelayDb;
    const targetLink = and(
      eq(relayEnvironmentLinks.userId, input.toUserId),
      eq(relayEnvironmentLinks.environmentId, input.environmentId),
    );
    const activeTarget = yield* db
      .select({ userId: relayEnvironmentLinks.userId })
      .from(relayEnvironmentLinks)
      .where(and(targetLink, isNull(relayEnvironmentLinks.revokedAt)))
      .limit(1);
    const targetAllocation = yield* db
      .select({ userId: relayManagedEndpointAllocations.userId })
      .from(relayManagedEndpointAllocations)
      .where(
        and(
          eq(relayManagedEndpointAllocations.userId, input.toUserId),
          eq(relayManagedEndpointAllocations.environmentId, input.environmentId),
        ),
      )
      .limit(1);
    if (activeTarget.length > 0 || targetAllocation.length > 0) return "conflict" as const;
    // With no allocation left, a revoked row at the target is history that would block the key.
    yield* db
      .delete(relayEnvironmentLinks)
      .where(and(targetLink, isNotNull(relayEnvironmentLinks.revokedAt)));
    const now = DateTime.formatIso(yield* DateTime.now);
    const moved = yield* db
      .update(relayEnvironmentLinks)
      .set({ userId: input.toUserId, ownerUserId: input.ownerUserId, updatedAt: now })
      .where(
        and(
          eq(relayEnvironmentLinks.userId, input.fromUserId),
          eq(relayEnvironmentLinks.environmentId, input.environmentId),
          isNull(relayEnvironmentLinks.revokedAt),
        ),
      )
      .returning({ environmentId: relayEnvironmentLinks.environmentId });
    if (moved.length === 0) return "not_found" as const;
    // `updatedAt` stays: tunnel limits read it as the allocation's own last reservation.
    yield* db
      .update(relayManagedEndpointAllocations)
      .set({ userId: input.toUserId })
      .where(
        and(
          eq(relayManagedEndpointAllocations.userId, input.fromUserId),
          eq(relayManagedEndpointAllocations.environmentId, input.environmentId),
        ),
      );
    return "moved" as const;
  },
  // PGlite test builders cannot `.pipe`, so errors are mapped once for the whole move.
  (effect, input) =>
    Effect.mapError(
      effect,
      (cause) =>
        new LinkMovePersistenceError({
          fromUserId: input.fromUserId,
          toUserId: input.toUserId,
          environmentId: input.environmentId,
          cause,
        }),
    ),
);

/**
 * Switches the caller's link to `environmentId` between `Personal` (the owner's
 * `workspace_<id>:user_<id>`) and `Shared` (`workspace_<id>`). The owner may switch it; a `manage`
 * token may switch a `Shared` link (Convex acts for the owner with one). Already in the requested
 * mode succeeds without a write.
 */
export const setLinkAccessMode = Effect.fn("relay.fide.set_link_access_mode")(function* (
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  principal: AccessModePrincipal,
  input: {
    readonly environmentId: string;
    readonly accessMode: RelayClientEnvironmentAccessMode;
  },
) {
  const { environmentId, accessMode } = input;
  const workspaceUserId = principal.userId;
  const { personalUserId } = principal;
  if (
    !requiresFideServer(workspaceUserId) ||
    personalUserId === undefined ||
    !personalUserId.startsWith(`${workspaceUserId}:`)
  ) {
    return yield* new FideAccessForbidden({ ownerUserId: workspaceUserId, environmentId });
  }
  let current: EnvironmentLinks.RelayLinkedEnvironmentRecord | null = null;
  let currentUserId = workspaceUserId;
  for (const userId of accessibleUserIds(principal)) {
    current = yield* links.getForUser({ userId, environmentId });
    if (current !== null) {
      currentUserId = userId;
      break;
    }
  }
  if (current === null) {
    return yield* new FideAccessModeRejected({
      environmentId,
      reason: "environment_link_not_found",
    });
  }
  const recordedOwnerUserId =
    currentUserId === workspaceUserId ? (current.ownerUserId ?? null) : currentUserId;
  const managedByWorkspace = canManageOwner(principal, currentUserId);
  if (recordedOwnerUserId !== personalUserId && !managedByWorkspace) {
    return yield* new FideAccessForbidden({ ownerUserId: currentUserId, environmentId });
  }
  if (accessMode === "shared" && currentUserId === workspaceUserId) {
    return { accessMode, userId: currentUserId };
  }
  // Legacy shared sandboxes linked before `fide_link_owner` have no stored owner; Convex's manage
  // token supplies the verified creator via `personalUserId`.
  const ownerUserId =
    recordedOwnerUserId ?? (managedByWorkspace ? personalUserId : null);
  if (ownerUserId === null || !ownerUserId.startsWith(`${workspaceUserId}:`)) {
    return yield* new FideAccessModeRejected({ environmentId, reason: "link_owner_unknown" });
  }
  const targetUserId = accessMode === "shared" ? workspaceUserId : ownerUserId;
  if (targetUserId === currentUserId) return { accessMode, userId: currentUserId };
  if (accessMode === "shared" && current.fideServer !== true) {
    return yield* new FideAccessModeRejected({ environmentId, reason: "fide_server_required" });
  }
  const transactions = yield* RelayDb.RelayTransactions;
  const outcome = yield* transactions.withTransaction(
    moveLinkToUser({
      environmentId,
      fromUserId: currentUserId,
      toUserId: targetUserId,
      ownerUserId,
    }),
  );
  if (outcome !== "moved") {
    return yield* new FideAccessModeRejected({
      environmentId,
      reason: outcome === "conflict" ? "link_conflict" : "environment_link_not_found",
    });
  }
  return { accessMode, userId: targetUserId };
});

const currentTraceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => "unavailable"),
);

export const layerFideClientApi = HttpApiBuilder.group(
  RelayApi,
  "fideClient",
  Effect.fnUntraced(function* (handlers) {
    const links = yield* EnvironmentLinks.EnvironmentLinks;
    return handlers.handle(
      "setEnvironmentAccessMode",
      Effect.fn("relay.api.fide_client.setEnvironmentAccessMode")(function* ({ params, payload }) {
        const principal = yield* RelayClientPrincipal;
        return yield* setLinkAccessMode(links, principal, {
          environmentId: params.environmentId,
          accessMode: payload.accessMode,
        }).pipe(
          Effect.map((switched) => ({ ...switched, environmentId: params.environmentId })),
          mapForbiddenToAuthInvalid,
          Effect.catchTags({
            FideAccessModeRejected: (error) =>
              currentTraceId.pipe(
                Effect.flatMap((traceId) =>
                  Effect.fail(
                    new RelayEnvironmentAccessModeRejectedError({
                      code: "environment_access_mode_rejected",
                      reason: error.reason,
                      traceId,
                    }),
                  ),
                ),
              ),
          }),
          Effect.catchTags({
            EnvironmentLinkLookupPersistenceError: () => internalError("database_unavailable"),
            LinkMovePersistenceError: () => internalError("persistence_failed"),
            SqlError: () => internalError("persistence_failed"),
          }),
        );
      }),
    );
  }),
);

const internalError = (reason: RelayInternalError["reason"]) =>
  currentTraceId.pipe(
    Effect.flatMap((traceId) =>
      Effect.fail(new RelayInternalError({ code: "internal_error", reason, traceId })),
    ),
  );
