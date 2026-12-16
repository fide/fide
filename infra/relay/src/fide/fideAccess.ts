import { DEFAULT_MANAGED_TUNNEL_LIMIT, RelayAuthInvalidError } from "@t3tools/contracts/relay";
import type {
  RelayClientEnvironmentRecord,
  RelayClientPrincipal,
  RelayEnvironmentLinkRequest,
} from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";

// A relay subject is one of: `workspace_<id>` (shared with the workspace), `workspace_<id>:user_<id>`
// (a `Personal` machine), or a legacy `user_<id>`. A token's `userId` is the first, and its optional
// `personalUserId` is the second, so one session sees both without a second token.
type FideAccessPrincipal = Pick<
  RelayClientPrincipal["Service"],
  "userId" | "scope" | "personalUserId"
>;

export const linkRequest = (
  principal: RelayClientPrincipal["Service"],
  request: RelayEnvironmentLinkRequest,
) => ({
  userId: principal.userId,
  ...(principal.personalUserId ? { personalUserId: principal.personalUserId } : {}),
  ...(principal.linkOwnerUserId ? { linkOwnerUserId: principal.linkOwnerUserId } : {}),
  request,
});

export class FideAccessForbidden extends Schema.TaggedError<FideAccessForbidden>()(
  "FideAccessForbidden",
  { ownerUserId: Schema.String, environmentId: Schema.String },
) {
  override get message(): string {
    return `Token scope does not allow managing environment '${this.environmentId}'`;
  }
}

export const WORKSPACE_MANAGED_TUNNEL_LIMIT = 25;

export const accessibleUserIds = (principal: FideAccessPrincipal): ReadonlyArray<string> => [
  principal.userId,
  ...(principal.personalUserId && principal.personalUserId !== principal.userId
    ? [principal.personalUserId]
    : []),
];

// A caller always manages its own `Personal` machines. Shared ones need a `manage` token; a token
// without a scope (a DPoP session) never does.
export const canManageOwner = (principal: FideAccessPrincipal, ownerUserId: string): boolean =>
  ownerUserId === principal.personalUserId ||
  (ownerUserId === principal.userId && principal.scope === "manage");

// `workspace_<id>` is shared by the workspace; `workspace_<id>:user_<id>` belongs to one member and keeps the personal cap.
const isWorkspaceOwner = (userId: string): boolean =>
  userId.startsWith("workspace_") && !userId.includes(":");

/** `Shared` links need a `fide` server so its turn-start provider guard runs; `Personal` stays open to stock `t3`. */
export const requiresFideServer = isWorkspaceOwner;

/**
 * The member a new link records as its owner. A `Shared` link takes an explicit `linkOwnerUserId`
 * (sandbox seed tokens, which carry no personal relay access) or the linking token's personal subject.
 */
export const linkOwnerUserId = (
  principal: Pick<FideAccessPrincipal, "userId" | "personalUserId"> & {
    readonly linkOwnerUserId?: string;
  },
): string | null =>
  isWorkspaceOwner(principal.userId)
    ? (principal.linkOwnerUserId ?? principal.personalUserId ?? null)
    : principal.userId;

/** Owner and caller claims the relay signs into a `Shared` mint proof for the `fide` server's guard. */
export const mintProofOwnershipClaims = (input: {
  readonly linkUserId: string;
  readonly ownerUserId: string | null;
  readonly callerUserId: string | undefined;
}): { readonly ownerUserId?: string | null; readonly callerUserId?: string } =>
  isWorkspaceOwner(input.linkUserId)
    ? {
        ownerUserId: input.ownerUserId,
        ...(input.callerUserId ? { callerUserId: input.callerUserId } : {}),
      }
    : {};

export const defaultManagedTunnelLimit = (userId: string): number =>
  isWorkspaceOwner(userId) ? WORKSPACE_MANAGED_TUNNEL_LIMIT : DEFAULT_MANAGED_TUNNEL_LIMIT;

export const listAccessibleEnvironments = Effect.fn("relay.fide.list_accessible_environments")(
  function* (links: EnvironmentLinks.EnvironmentLinks["Service"], principal: FideAccessPrincipal) {
    const byEnvironmentId = new Map<string, RelayClientEnvironmentRecord>();
    for (const userId of accessibleUserIds(principal)) {
      const accessMode =
        userId === principal.personalUserId
          ? ("personal" as const)
          : isWorkspaceOwner(userId)
            ? ("shared" as const)
            : undefined;
      const canManage = canManageOwner(principal, userId);
      for (const environment of yield* links.listForUser({ userId })) {
        if (!byEnvironmentId.has(environment.environmentId)) {
          byEnvironmentId.set(environment.environmentId, {
            ...environment,
            ...(accessMode !== undefined ? { accessMode, canManage } : {}),
          });
        }
      }
    }
    return [...byEnvironmentId.values()];
  },
);

/** The user id that owns the caller's active link to `environmentId`, or null when the caller has none. */
export const findLinkOwner = Effect.fn("relay.fide.find_link_owner")(function* (
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  principal: FideAccessPrincipal,
  environmentId: string,
) {
  for (const userId of accessibleUserIds(principal)) {
    if ((yield* links.getForUser({ userId, environmentId })) !== null) return userId;
  }
  return null;
});

const workspaceOfMember = (userId: string): string | null =>
  /^(workspace_[^:]+):user_[^:]+$/.exec(userId)?.[1] ?? null;

const ownedSharedLink = Effect.fn("relay.fide.owned_shared_link")(function* (
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  input: {
    readonly workspaceUserId: string;
    readonly memberUserId: string;
    readonly environmentId: string;
    readonly includeRevoked?: boolean;
  },
) {
  const link = yield* links.getForUser({
    userId: input.workspaceUserId,
    environmentId: input.environmentId,
    ...(input.includeRevoked === true ? { includeRevoked: true } : {}),
  });
  return link !== null && link.ownerUserId === input.memberUserId ? link : null;
});

/**
 * An access-mode switch moves a link between subjects, but the server's token keeps the one it
 * signed in with. A relink stays on whichever of the caller's subjects holds this environment's
 * link for the same key (a `Shared` one only when the caller owns it), else the token's subject.
 */
export const resolveLinkSubject = Effect.fn("relay.fide.resolve_link_subject")(function* (
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  input: {
    readonly userId: string;
    readonly personalUserId?: string;
    readonly environmentId: string;
    readonly environmentPublicKey: string;
  },
) {
  const memberUserId =
    input.personalUserId ?? (workspaceOfMember(input.userId) !== null ? input.userId : undefined);
  const workspaceUserId = memberUserId === undefined ? null : workspaceOfMember(memberUserId);
  const direct = [input.userId, memberUserId].filter(
    (userId, index, all): userId is string => userId !== undefined && all.indexOf(userId) === index,
  );
  for (const userId of direct) {
    const link = yield* links.getForUser({ userId, environmentId: input.environmentId });
    if (link === null || link.environmentPublicKey !== input.environmentPublicKey) continue;
    return {
      userId,
      ...(memberUserId !== undefined && memberUserId !== userId
        ? { personalUserId: memberUserId }
        : {}),
    };
  }
  if (workspaceUserId !== null && memberUserId !== undefined && workspaceUserId !== input.userId) {
    const shared = yield* ownedSharedLink(links, {
      workspaceUserId,
      memberUserId,
      environmentId: input.environmentId,
    });
    if (shared !== null && shared.environmentPublicKey === input.environmentPublicKey) {
      return { userId: workspaceUserId, personalUserId: memberUserId };
    }
  }
  return {
    userId: input.userId,
    ...(input.personalUserId !== undefined ? { personalUserId: input.personalUserId } : {}),
  };
});

/** The owner that environment proofs are minted for; without a link it is the token's own subject, which then reports no link. */
export const resolveLinkOwner = Effect.fn("relay.fide.resolve_link_owner")(function* (
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  principal: FideAccessPrincipal,
  environmentId: string,
) {
  return (yield* findLinkOwner(links, principal, environmentId)) ?? principal.userId;
});

export const connectIdentity = Effect.fnUntraced(function* (
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  principal: FideAccessPrincipal,
  environmentId: string,
) {
  return {
    userId: yield* resolveLinkOwner(links, principal, environmentId),
    ...(principal.personalUserId ? { callerUserId: principal.personalUserId } : {}),
  };
});

/**
 * The owners a destructive request may act on. An active link pins one owner and the caller must be
 * allowed to manage it. A `Personal` CLI manage token also follows a link switched to `Shared` when
 * it is that link's recorded owner (including a revoked row awaiting teardown). With no active link
 * it falls to every owner the caller manages, so a retried unlink or release can finish cleanup.
 */
export const resolveManageableOwners = Effect.fn("relay.fide.resolve_manageable_owners")(function* (
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  principal: FideAccessPrincipal,
  environmentId: string,
) {
  const ownerUserId = yield* findLinkOwner(links, principal, environmentId);
  if (ownerUserId !== null) {
    if (!canManageOwner(principal, ownerUserId)) {
      return yield* new FideAccessForbidden({ ownerUserId, environmentId });
    }
    return [ownerUserId];
  }
  const manageable = accessibleUserIds(principal).filter((userId) =>
    canManageOwner(principal, userId),
  );
  // A Personal CLI token carries no workspace subject; follow a switched Shared link only when
  // this member owns it (never teammates' links or unowned team sandboxes).
  const workspaceUserId = principal.scope === "manage" ? workspaceOfMember(principal.userId) : null;
  if (workspaceUserId !== null && !manageable.includes(workspaceUserId)) {
    if (
      (yield* ownedSharedLink(links, {
        workspaceUserId,
        memberUserId: principal.userId,
        environmentId,
      })) !== null
    ) {
      return [workspaceUserId];
    }
    if (
      (yield* ownedSharedLink(links, {
        workspaceUserId,
        memberUserId: principal.userId,
        environmentId,
        includeRevoked: true,
      })) !== null
    ) {
      return [...manageable, workspaceUserId];
    }
  }
  return manageable;
});

const currentTraceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => "unavailable"),
);

/** Maps `FideAccessForbidden` to the relay's standard `not_authorized` HTTP error. */
export const mapForbiddenToAuthInvalid = <A, E, R>(
  effect: Effect.Effect<A, E | FideAccessForbidden, R>,
) =>
  effect.pipe(
    Effect.catchTags({
      FideAccessForbidden: () =>
        currentTraceId.pipe(
          Effect.flatMap((traceId) =>
            Effect.fail(
              new RelayAuthInvalidError({
                code: "auth_invalid",
                reason: "not_authorized",
                traceId,
              }),
            ),
          ),
        ),
    }),
  );

/** Runs `act` for each owner a destructive request may touch; true if any returned true. */
export const someManageableOwner = Effect.fn("relay.fide.some_manageable_owner")(function* <E, R>(
  links: EnvironmentLinks.EnvironmentLinks["Service"],
  principal: FideAccessPrincipal,
  environmentId: string,
  act: (input: {
    readonly userId: string;
    readonly environmentId: string;
  }) => Effect.Effect<boolean, E, R>,
) {
  let result = false;
  for (const ownerUserId of yield* resolveManageableOwners(links, principal, environmentId)) {
    result = (yield* act({ userId: ownerUserId, environmentId })) || result;
  }
  return result;
}, mapForbiddenToAuthInvalid);
