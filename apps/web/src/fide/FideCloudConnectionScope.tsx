import { useAtomValue } from "@effect/atom-react";
import { useFideSession } from "@fide-work/auth/react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAction, useConvexAuth } from "convex/react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { toastManager } from "~/components/ui/toast";
import { environmentCatalog } from "~/connection/catalog";
import { useAtomCommand } from "~/state/use-atom-command";
import { cloudApi } from "./convexApi";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { useSignedInQuery } from "./useSignedInQuery";
import type { ConnectedCloudSandbox } from "./cloudConnections";
import { cloudConnections, savedSandboxSelections } from "./cloudConnectionState";
import { connectCloudEnvironment } from "./cloudConnectionCommands";
import { useWorkspaceConnections } from "./FideWorkspaceConnectionSync";

/** Re-pair non-renewable 1-hour sandbox sessions 5 minutes before expiry so sockets reconnect seamlessly. */
const SANDBOX_REPAIR_LEAD_MS = 5 * 60_000;

/** The connected environment for a sandbox, or undefined while it is not connected. */
export function useFideCloudConnectedEnvironmentId(publicId: string) {
  return useSyncExternalStore(cloudConnections.subscribe, () =>
    cloudConnections.connectedEnvironmentId(publicId),
  );
}

/** Environment ids for the workspace's cloud sandboxes (connected or not). Fide lists them with its own rows, not the environment or Fide Connect discovery rows. */
export function useFideCloudSandboxEnvironmentIds() {
  return useSyncExternalStore(cloudConnections.subscribe, cloudConnections.sandboxEnvironmentIds);
}

/** The workspace sandbox matching `environmentId` (connected or not), if any. */
export function useFideCloudSandbox(environmentId: string | null) {
  return useSyncExternalStore(cloudConnections.subscribe, () =>
    environmentId === null ? undefined : cloudConnections.sandboxForEnvironment(environmentId),
  );
}

/** The workspace whose cloud sandbox list is currently loaded, or null while loading or signed out. */
export function useFideCloudScopeWorkspaceId() {
  return useSyncExternalStore(cloudConnections.subscribe, cloudConnections.scopeWorkspacePublicId);
}

/** Whether a connect or reconnect attempt is currently in flight for `environmentId`. */
export function useFideCloudSandboxConnecting(environmentId: string | null) {
  return useSyncExternalStore(cloudConnections.subscribe, () =>
    environmentId === null ? false : cloudConnections.isConnecting(environmentId),
  );
}

export function useFideCloudConnect() {
  const createPairing = useAction(cloudApi.environmentServer.request);
  const connect = useAtomCommand(connectCloudEnvironment, { reportFailure: false });
  return async (
    publicId: string,
    workspacePublicId: string,
    options?: { readonly silent?: boolean },
  ) => {
    const ticket = cloudConnections.begin(publicId, workspacePublicId);
    const silent = options?.silent === true;
    if (!silent) cloudConnections.markConnecting(ticket);
    try {
      const result = await connect({
        ticket,
        requestPairing: async (proofKeyThumbprint) => {
          const answer = await createPairing({
            publicId,
            operation: "pairing.create",
            proofKeyThumbprint,
          });
          if (answer.operation !== "pairing.create") {
            throw new Error("The sandbox did not return a pairing code.");
          }
          return answer.pairing.credential;
        },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const cause = squashAtomCommandFailure(result);
        throw cause instanceof Error ? cause : new Error("Could not connect the sandbox.");
      }
      return result.value;
    } finally {
      if (!silent) cloudConnections.unmarkConnecting(ticket);
    }
  };
}

/** Watches a connected sandbox for auth expiry (e.g. after sleep/wake) and triggers a one-shot silent re-pair. */
function CloudSandboxAuthWatcher({
  entry,
  onAuthBlocked,
}: {
  readonly entry: ConnectedCloudSandbox;
  readonly onAuthBlocked: (entry: ConnectedCloudSandbox) => void;
}) {
  const stateResult = useAtomValue(environmentCatalog.stateAtom(entry.environmentId));
  const state = Option.getOrUndefined(AsyncResult.value(stateResult));
  const blockedKey =
    state?.phase === "blocked" &&
    state.lastFailure?._tag === "ConnectionBlockedError" &&
    state.lastFailure.reason === "authentication"
      ? `${entry.publicId}:${entry.credentialKey}`
      : null;
  const notifyAuthBlocked = useEffectEvent(() => onAuthBlocked(entry));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers silent Convex re-pairing when a non-renewable sandbox session reaches auth-blocked state
  useEffect(() => {
    if (blockedKey !== null) notifyAuthBlocked();
  }, [blockedKey]);

  return null;
}

export function FideCloudConnectionScope() {
  const session = useFideSession();
  const convex = useConvexAuth();
  const authenticated =
    !session.isPending &&
    !session.error &&
    !!session.data &&
    !convex.isLoading &&
    convex.isAuthenticated;
  const { workspace } = useFideActiveWorkspace();
  // Owners and members both use the workspace's sandboxes; managing them is the owner's.
  const workspacePublicId = authenticated ? (workspace?.publicId ?? null) : null;
  const environments = useSignedInQuery(
    cloudApi.environments.list,
    authenticated && workspacePublicId ? { workspacePublicId } : "skip",
  );
  const sessionId = authenticated ? session.data?.session.id : undefined;
  const userId = authenticated ? session.data?.user.id : undefined;
  const saved = useWorkspaceConnections();
  const connect = useFideCloudConnect();
  const connectedSandboxes = useSyncExternalStore(
    cloudConnections.subscribe,
    cloudConnections.connectedEntries,
  );
  const inFlight = useRef(new Set<string>());
  const attemptedRepairs = useRef(new Set<string>());
  const reconnect = useEffectEvent((publicId: string, workspaceId: string, key: string) => {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    void connect(publicId, workspaceId)
      .catch((cause: unknown) => {
        toastManager.add({
          type: "error",
          title: "Could not reconnect sandbox",
          description:
            cause instanceof Error ? cause.message : "Reconnect from Settings → Environments.",
        });
      })
      .finally(() => {
        inFlight.current.delete(key);
      });
  });

  const repairSilently = useEffectEvent(
    (entry: ConnectedCloudSandbox, reason: "proactive" | "blocked") => {
      const attemptKey = `${reason}:${entry.publicId}:${entry.credentialKey}`;
      if (attemptedRepairs.current.has(attemptKey)) return;
      attemptedRepairs.current.add(attemptKey);
      void connect(entry.publicId, entry.workspacePublicId, { silent: true }).catch(() => {
        // Removed members and offline hosts stay stopped cleanly instead of retrying in a loop.
        if (reason === "blocked") {
          toastManager.add({
            type: "error",
            title: "Sandbox access ended",
            description:
              "This session could not be renewed. Your workspace access may have been revoked or the sandbox switched to Personal.",
          });
        }
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scopes runtime cloud connections to the authenticated Convex workspace, its live environment list, and the saved connection list
  useEffect(() => {
    const scope =
      sessionId && userId && workspacePublicId && environments
        ? { sessionId, userId, workspacePublicId, environments }
        : null;
    cloudConnections.setScope(scope);
    const selections = savedSandboxSelections(saved);
    if (
      scope !== null &&
      saved !== null &&
      saved.userId === scope.userId &&
      saved.workspacePublicId === scope.workspacePublicId
    ) {
      cloudConnections.pruneUnselected(selections);
    }
    for (const selected of cloudConnections.reconnectable(selections)) {
      const ticket = cloudConnections.begin(selected.publicId, selected.workspacePublicId);
      reconnect(
        selected.publicId,
        selected.workspacePublicId,
        `${ticket.epoch}:${selected.publicId}`,
      );
    }
  }, [sessionId, userId, workspacePublicId, environments, saved]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules one proactive Convex re-pair before the earliest connected 1-hour sandbox credential expires
  useEffect(() => {
    const now = Date.now();
    for (const entry of cloudConnections.dueForRefresh(now, SANDBOX_REPAIR_LEAD_MS)) {
      repairSilently(entry, "proactive");
    }
    let nextDeadline: number | null = null;
    for (const entry of connectedSandboxes) {
      if (entry.expiresAtEpochMs === null) continue;
      if (attemptedRepairs.current.has(`proactive:${entry.publicId}:${entry.credentialKey}`)) {
        continue;
      }
      const dueAt = entry.expiresAtEpochMs - SANDBOX_REPAIR_LEAD_MS;
      if (nextDeadline === null || dueAt < nextDeadline) nextDeadline = dueAt;
    }
    if (nextDeadline === null) return;
    const delayMs = Math.max(0, nextDeadline - Date.now());
    const timer = window.setTimeout(() => {
      for (const entry of cloudConnections.dueForRefresh(Date.now(), SANDBOX_REPAIR_LEAD_MS)) {
        repairSilently(entry, "proactive");
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [connectedSandboxes]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revokes the runtime cloud connection source when its authentication provider unmounts
  useEffect(() => () => cloudConnections.setScope(null), []);
  return (
    <>
      {connectedSandboxes.map((entry) => (
        <CloudSandboxAuthWatcher
          key={entry.publicId}
          entry={entry}
          onAuthBlocked={(target) => repairSilently(target, "blocked")}
        />
      ))}
    </>
  );
}
