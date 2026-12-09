import type { FideAuth } from "@fide-work/auth/react";
import {
  createCloudAccountService,
  type CloudAccountHandlers,
  type CloudAccountSource,
} from "@t3tools/client-runtime/relay";

import { cloudApi } from "./convexApi";

export interface FideAuthSnapshot {
  readonly sessionPending: boolean;
  readonly sessionFailed: boolean;
  readonly userId: string | null;
  readonly convexLoading: boolean;
  readonly convexAuthenticated: boolean;
}

/**
 * The signed-in Fide account in the convention the relay account service and the Clerk-shaped
 * hooks share: `undefined` while it is not known, `null` when signed out, else the user ID.
 * A failed session read stays unknown instead of reporting a sign-out.
 */
export function fideAccountId(snapshot: FideAuthSnapshot): string | null | undefined {
  if (snapshot.sessionPending || snapshot.sessionFailed) return undefined;
  if (snapshot.userId === null) return null;
  if (snapshot.convexLoading) return undefined;
  return snapshot.convexAuthenticated ? snapshot.userId : null;
}

/**
 * The user the relay account service observes. Unlike `fideAccountId`, Convex refusing a session
 * that still has a user stays unknown: the service's sign-out cleanup deletes every saved relay
 * environment, and a Convex token that briefly fails to refresh must not trigger it.
 */
export function fideRelayUserId(snapshot: FideAuthSnapshot): string | null | undefined {
  const accountId = fideAccountId(snapshot);
  return accountId === null && snapshot.userId !== null ? undefined : accountId;
}

/**
 * The relay account for a signed-in user in one workspace, in the same convention as
 * `fideAccountId`. A workspace switch is an account switch, so the relay session, the sandboxes,
 * and the workspace's linked computers are replaced together. `undefined` while the user or the
 * workspace list is not known; `null` when signed out or when the user has no workspace.
 */
export function fideRelayAccountId(
  userId: string | null | undefined,
  workspacePublicId: string | null | undefined,
): string | null | undefined {
  if (userId === undefined) return undefined;
  if (userId === null) return null;
  if (workspacePublicId === undefined) return undefined;
  if (workspacePublicId === null) return null;
  return `${workspacePublicId}:${userId}`;
}

/** Mints a relay token for one workspace. Each call is a fresh token; callers cache by expiry. */
export async function mintFideRelayToken(
  convex: FideAuth["convex"],
  workspacePublicId: string,
): Promise<string> {
  const { token } = await convex.action(cloudApi.relayToken.mint, { workspacePublicId });
  return token;
}

export interface FideRelayAccountOptions {
  readonly handlers: Pick<
    CloudAccountHandlers<CloudAccountSource>,
    "deactivate" | "detach" | "cleanUp"
  >;
  readonly activate: (accountId: string, readToken: () => Promise<string | null>) => void;
  /** Receives the workspace the session was activated for, so a session never mints for another. */
  readonly readToken: (workspacePublicId: string) => Promise<string>;
}

type AccountListener = Parameters<CloudAccountSource["addListener"]>[0];

/**
 * Feeds the signed-in Fide account and its active workspace into the relay account service Clerk
 * drives upstream, so activation, account switches, and sign-out cleanup behave the same.
 */
export function createFideRelayAccount({ handlers, activate, readToken }: FideRelayAccountOptions) {
  const listeners = new Set<AccountListener>();
  const source: CloudAccountSource = {
    addListener: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  // The service activates an account later than it is published, after the previous one is cleaned
  // up, so the workspace is looked up by account rather than read from whatever is current then.
  const workspaceByAccount = new Map<string, string>();
  // Tracked separately so an auth drop (`userId: undefined`) pauses minting without cleaning up.
  let currentUserId: string | null | undefined;
  const service = createCloudAccountService<CloudAccountSource>({
    ...handlers,
    activate: ({ accountId }) => {
      const workspacePublicId = workspaceByAccount.get(accountId);
      if (workspacePublicId === undefined) {
        throw new Error(`No workspace was published for relay account ${accountId}.`);
      }
      activate(accountId, () =>
        currentUserId ? readToken(workspacePublicId) : Promise.resolve(null),
      );
    },
  });
  return {
    attach: () => {
      const detach = service.attach(source);
      return () => {
        currentUserId = undefined;
        detach();
      };
    },
    publish: (userId: string | null | undefined, workspacePublicId: string | null | undefined) => {
      currentUserId = userId;
      const accountId = fideRelayAccountId(userId, workspacePublicId);
      if (typeof accountId === "string" && workspacePublicId) {
        workspaceByAccount.set(accountId, workspacePublicId);
      }
      const user =
        accountId === undefined ? undefined : accountId === null ? null : { id: accountId };
      for (const listener of listeners) listener({ user });
    },
  };
}
