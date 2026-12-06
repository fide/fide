import { useAtomValue } from "@effect/atom-react";
import { useFideSession } from "@fide-work/auth/react";
import {
  hasRelayRoute,
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts";
import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";

import { toastManager } from "~/components/ui/toast";
import { useRelayEnvironmentDiscovery } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { workspaceConnections } from "./cloudConnectionState";
import { cloudApi } from "./convexApi";
import { fideRelayAccountId } from "./fideRelayAccount";
import { useFideAccountId } from "./useFideAccountId";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { useSignedInQuery } from "./useSignedInQuery";
import {
  reconcileRegisterRelay,
  reconcileRemoveRelayRoute,
  upstreamEnvironmentCatalog,
} from "./workspaceConnectionCatalog";
import { planRelayReconciliation } from "./workspaceConnections";

function reportFailure(title: string, cause: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: cause instanceof Error ? cause.message : "Try again from Settings → Environments.",
  });
}

/** The saved connections for the active workspace and which of them this device hides. */
export function useWorkspaceConnections() {
  return useSyncExternalStore(workspaceConnections.subscribe, workspaceConnections.current);
}

export type RelayReconcileStatus = "idle" | "registering" | "failed";

const relayReconcileListeners = new Set<() => void>();
const relayReconcileState: {
  workspacePublicId: string | null;
  registering: Set<string>;
  failed: Set<string>;
} = {
  workspacePublicId: null,
  registering: new Set(),
  failed: new Set(),
};

function notifyRelayReconcile() {
  for (const listener of relayReconcileListeners) listener();
}

function resetRelayReconcile(workspacePublicId: string | null) {
  if (
    relayReconcileState.workspacePublicId === workspacePublicId &&
    relayReconcileState.registering.size === 0 &&
    relayReconcileState.failed.size === 0
  ) {
    return;
  }
  relayReconcileState.workspacePublicId = workspacePublicId;
  relayReconcileState.registering.clear();
  relayReconcileState.failed.clear();
  notifyRelayReconcile();
}

function subscribeRelayReconcile(listener: () => void) {
  relayReconcileListeners.add(listener);
  return () => {
    relayReconcileListeners.delete(listener);
  };
}

/** Whether saved relay reconciliation is currently registering or has failed for `environmentId`. */
export function useFideRelayReconcileStatus(
  environmentId: string | null,
  workspacePublicId: string | null,
): RelayReconcileStatus {
  return useSyncExternalStore(subscribeRelayReconcile, (): RelayReconcileStatus => {
    if (
      environmentId === null ||
      workspacePublicId === null ||
      relayReconcileState.workspacePublicId !== workspacePublicId
    ) {
      return "idle";
    }
    if (relayReconcileState.registering.has(environmentId)) return "registering";
    if (relayReconcileState.failed.has(environmentId)) return "failed";
    return "idle";
  });
}

/**
 * Loads the signed-in user's saved connections for the active workspace and makes this device's
 * relay routes match them. A workspace switch deletes every relay route (upstream treats it as an
 * account switch), so this runs once the relay session for the new workspace is active.
 */
export function FideWorkspaceConnectionSync() {
  const session = useFideSession();
  const convex = useConvexAuth();
  const authenticated =
    !session.isPending &&
    !session.error &&
    !!session.data &&
    !convex.isLoading &&
    convex.isAuthenticated;
  const userId = authenticated ? session.data?.user.id : undefined;
  const { workspace } = useFideActiveWorkspace();
  const workspacePublicId = authenticated ? (workspace?.publicId ?? null) : null;
  const saved = useSignedInQuery(
    cloudApi.workspaceConnections.list,
    authenticated && workspacePublicId ? { workspacePublicId } : "skip",
  );
  const add = useMutation(cloudApi.workspaceConnections.add);
  const remove = useMutation(cloudApi.workspaceConnections.remove);
  const rename = useMutation(cloudApi.workspaceConnections.rename);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scopes the saved connection list to the authenticated workspace and its live backend list
  useEffect(() => {
    workspaceConnections.setScope(
      userId && workspacePublicId && saved
        ? {
            userId,
            workspacePublicId,
            saved,
            writer: { add, remove, rename, reportFailure },
          }
        : null,
    );
  }, [userId, workspacePublicId, saved, add, remove, rename]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the saved connection list when its authentication provider unmounts
  useEffect(() => () => workspaceConnections.setScope(null), []);

  return <RelayReconciliation workspacePublicId={workspacePublicId} />;
}

function RelayReconciliation({ workspacePublicId }: { readonly workspacePublicId: string | null }) {
  const connections = useWorkspaceConnections();
  const catalog = useAtomValue(upstreamEnvironmentCatalog.catalogValueAtom);
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const discovery = useRelayEnvironmentDiscovery();
  const { relayUserId } = useFideAccountId();
  const register = useAtomCommand(reconcileRegisterRelay, { reportFailure: false });
  const removeRoute = useAtomCommand(reconcileRemoveRelayRoute, {
    reportFailure: false,
  });
  const inFlight = useRef(new Set<string>());
  // A failed step is not retried on every catalog change; switching workspaces tries again.
  const failed = useRef<{ workspacePublicId: string | null; keys: Set<string> }>({
    workspacePublicId: null,
    keys: new Set(),
  });
  const renamed = useRef(new Set<string>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets per-workspace relay reconciliation tracking when the active workspace changes or unmounts
  useEffect(() => {
    resetRelayReconcile(workspacePublicId);
    return () => resetRelayReconcile(null);
  }, [workspacePublicId]);

  const run = useEffectEvent(
    (
      key: string,
      title: string,
      command: () => Promise<AtomCommandResult<unknown, unknown>>,
      registerEnvironmentId?: string,
    ) => {
      if (failed.current.workspacePublicId !== workspacePublicId) {
        failed.current = { workspacePublicId, keys: new Set() };
      }
      const attempt = failed.current;
      if (inFlight.current.has(key) || attempt.keys.has(key)) return;
      inFlight.current.add(key);
      if (registerEnvironmentId !== undefined) {
        if (relayReconcileState.workspacePublicId !== workspacePublicId) {
          resetRelayReconcile(workspacePublicId);
        }
        relayReconcileState.registering.add(registerEnvironmentId);
        notifyRelayReconcile();
      }
      void command()
        .then((result) => {
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            attempt.keys.add(key);
            if (
              registerEnvironmentId !== undefined &&
              relayReconcileState.workspacePublicId === workspacePublicId
            ) {
              relayReconcileState.failed.add(registerEnvironmentId);
            }
            reportFailure(title, squashAtomCommandFailure(result));
          }
        })
        .finally(() => {
          inFlight.current.delete(key);
          if (registerEnvironmentId !== undefined) {
            relayReconcileState.registering.delete(registerEnvironmentId);
            notifyRelayReconcile();
          }
        });
    },
  );

  const apply = useEffectEvent((plan: ReturnType<typeof planRelayReconciliation>) => {
    for (const environmentId of plan.removeRoutes) {
      run(`remove:${environmentId}`, "Could not remove an environment from this device", () =>
        removeRoute(EnvironmentId.make(environmentId)),
      );
    }
    for (const row of plan.register) {
      run(
        `register:${row.id}`,
        `Could not connect ${row.label}`,
        () =>
          register(
            new RelayConnectionRegistration({
              target: new RelayConnectionTarget({
                environmentId: EnvironmentId.make(row.id),
                label: row.label,
              }),
            }),
          ),
        row.id,
      );
    }
  });

  const active =
    connections !== null &&
    catalog.isReady &&
    connections.workspacePublicId === workspacePublicId &&
    relaySession !== null &&
    relaySession.accountId === fideRelayAccountId(relayUserId, workspacePublicId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers saved relay routes and removes unsaved or deregistered ones whenever the saved list, the catalog, discovery, or the active relay account changes
  useEffect(() => {
    if (!active || connections === null) return;
    const unregisteredRelayIds = discovery.listed
      ? new Set(
          connections.saved
            .filter((row) => row.kind === "relay" && !discovery.environments.has(row.id))
            .map((row) => row.id),
        )
      : undefined;
    apply(
      planRelayReconciliation({
        snapshot: connections,
        relayEnvironmentIds: [...catalog.entries]
          .filter(([, entry]) => hasRelayRoute(entry))
          .map(([environmentId]) => environmentId),
        ...(unregisteredRelayIds ? { unregisteredRelayIds } : {}),
      }),
    );
  }, [active, connections, catalog, discovery]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps saved labels in step with the names the relay reports
  useEffect(() => {
    if (!active || connections === null) return;
    for (const row of connections.saved) {
      if (row.kind !== "relay") continue;
      const label = discovery.environments.get(row.id)?.environment.label;
      const key = `${row.id}:${label}`;
      if (label === undefined || label === row.label || renamed.current.has(key)) continue;
      renamed.current.add(key);
      workspaceConnections.inBackground(
        `Could not rename ${row.label}`,
        workspaceConnections.rename("relay", row.id, label).then(() => undefined),
      );
    }
  }, [active, connections, discovery]);

  return null;
}
