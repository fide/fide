import { useFideSession } from "@fide-work/auth/react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAction, useConvexAuth } from "convex/react";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { toastManager } from "~/components/ui/toast";
import { useAtomCommand } from "~/state/use-atom-command";
import { cloudApi } from "./convexApi";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { useSignedInQuery } from "./useSignedInQuery";
import { cloudConnections, savedSandboxSelections } from "./cloudConnectionState";
import { connectCloudEnvironment } from "./cloudConnectionCommands";
import { useWorkspaceConnections } from "./FideWorkspaceConnectionSync";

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
  return async (publicId: string, workspacePublicId: string) => {
    const ticket = cloudConnections.begin(publicId, workspacePublicId);
    cloudConnections.markConnecting(ticket);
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
      cloudConnections.unmarkConnecting(ticket);
    }
  };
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
  const inFlight = useRef(new Set<string>());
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revokes the runtime cloud connection source when its authentication provider unmounts
  useEffect(() => () => cloudConnections.setScope(null), []);
  return null;
}
