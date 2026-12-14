import {
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  type PlatformConnectionRegistration,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { CloudEnvironment } from "./convexApi";

export interface CloudConnectionScope {
  readonly sessionId: string;
  readonly userId: string;
  readonly workspacePublicId: string;
  readonly environments: readonly CloudEnvironment[];
}

export interface CloudConnectionTicket {
  readonly epoch: number;
  readonly publicId: string;
  readonly t3Url: string;
  readonly workspacePublicId: string;
}

export interface CloudConnectionSelection {
  readonly userId: string;
  readonly workspacePublicId: string;
  readonly publicId: string;
}

/** A currently connected sandbox and the credential lifetime used to schedule automatic re-pairing. */
export interface ConnectedCloudSandbox {
  readonly publicId: string;
  readonly workspacePublicId: string;
  readonly environmentId: EnvironmentId;
  readonly credentialKey: string;
  readonly expiresAtEpochMs: number | null;
}

/** Shows the sandbox under the name its workspace gave it, not the hostname its server reports. */
function named(registration: BearerConnectionRegistration, label: string) {
  if (registration.target.label === label && registration.profile.label === label)
    return registration;
  return new BearerConnectionRegistration({
    target: new BearerConnectionTarget({ ...registration.target, label }),
    profile: new BearerConnectionProfile({ ...registration.profile, label }),
    credential: registration.credential,
  });
}

/** Disconnecting removes a sandbox from the user's workspace everywhere, or only hides it here. */
export type CloudDisconnectScope = "everywhere" | "this-device";

export function createCloudConnections(selections: {
  readonly remember: (selection: CloudConnectionSelection, label: string) => void;
  /** Resolves once the removal is saved to the workspace; rejects if the save fails. */
  readonly forget: (selection: CloudConnectionSelection) => Promise<void>;
  readonly hide: (selection: CloudConnectionSelection) => void;
}) {
  let scope: CloudConnectionScope | null = null;
  let epoch = 0;
  const connected = new Map<
    string,
    { ticket: CloudConnectionTicket; registration: BearerConnectionRegistration }
  >();
  const connecting = new Map<string, Set<CloudConnectionTicket>>();
  const listeners = new Set<() => void>();
  // Told about every scope change too, since they read sandbox state as well as registrations.
  const watchers = new Set<() => void>();
  const snapshot = (): readonly PlatformConnectionRegistration[] =>
    [...connected.values()].map(({ registration }) => registration);
  let sandboxIds: readonly string[] = [];
  let connectedSnapshot: readonly ConnectedCloudSandbox[] = [];
  const syncConnectedSnapshot = () => {
    const next: ConnectedCloudSandbox[] = [];
    for (const [publicId, { ticket, registration }] of connected) {
      const credential = registration.credential;
      next.push({
        publicId,
        workspacePublicId: ticket.workspacePublicId,
        environmentId: registration.target.environmentId,
        credentialKey:
          credential._tag === "DpopConnectionCredential" ? credential.accessToken : credential.token,
        expiresAtEpochMs:
          credential._tag === "DpopConnectionCredential" ? credential.expiresAtEpochMs : null,
      });
    }
    if (
      next.length === connectedSnapshot.length &&
      next.every((entry, index) => {
        const previous = connectedSnapshot[index];
        return (
          previous !== undefined &&
          previous.publicId === entry.publicId &&
          previous.workspacePublicId === entry.workspacePublicId &&
          previous.environmentId === entry.environmentId &&
          previous.credentialKey === entry.credentialKey &&
          previous.expiresAtEpochMs === entry.expiresAtEpochMs
        );
      })
    ) {
      return;
    }
    connectedSnapshot = next;
  };
  const syncSandboxIds = () => {
    syncConnectedSnapshot();
    const next: string[] = [];
    const seen = new Set<string>();
    for (const environment of scope?.environments ?? []) {
      if (seen.has(environment.publicId)) continue;
      seen.add(environment.publicId);
      next.push(environment.publicId);
    }
    for (const { registration } of connected.values()) {
      const id = registration.target.environmentId;
      if (seen.has(id)) continue;
      seen.add(id);
      next.push(id);
    }
    if (next.length === sandboxIds.length && next.every((id, index) => sandboxIds[index] === id)) {
      return;
    }
    sandboxIds = next;
  };
  const changed = () => {
    syncSandboxIds();
    for (const listener of listeners) listener();
  };
  const watched = () => {
    for (const watcher of watchers) watcher();
  };

  function permitted(ticket: CloudConnectionTicket) {
    return (
      scope !== null &&
      ticket.epoch === epoch &&
      ticket.workspacePublicId === scope.workspacePublicId &&
      scope.environments.some(
        (environment) =>
          environment.publicId === ticket.publicId &&
          environment.status === "running" &&
          environment.t3Url === ticket.t3Url,
      )
    );
  }

  function assertAccess(ticket: CloudConnectionTicket) {
    if (!permitted(ticket) || scope === null)
      throw new Error("Cloud access changed. Sign in to the owning workspace and connect again.");
    return scope;
  }

  function setScope(next: CloudConnectionScope | null) {
    if (
      scope?.sessionId !== next?.sessionId ||
      scope?.workspacePublicId !== next?.workspacePublicId ||
      scope?.userId !== next?.userId
    ) {
      epoch += 1;
      connecting.clear();
    }
    scope = next;
    let updated = false;
    for (const [publicId, { ticket, registration }] of connected) {
      if (!permitted(ticket)) {
        connected.delete(publicId);
        updated = true;
        continue;
      }
      const name = next?.environments.find(
        (environment) => environment.publicId === publicId,
      )?.name;
      const renamed = name === undefined ? registration : named(registration, name);
      if (renamed !== registration) {
        connected.set(publicId, { ticket, registration: renamed });
        updated = true;
      }
    }
    syncSandboxIds();
    if (updated) changed();
    watched();
  }

  function begin(publicId: string, workspacePublicId: string): CloudConnectionTicket {
    const environment = scope?.environments.find(
      (environment) => environment.publicId === publicId,
    );
    if (
      scope === null ||
      scope.workspacePublicId !== workspacePublicId ||
      environment?.status !== "running" ||
      !environment.t3Url
    ) {
      throw new Error("Sign in to the owning workspace before connecting this running sandbox.");
    }
    return { epoch, publicId, workspacePublicId, t3Url: environment.t3Url };
  }

  function markConnecting(ticket: CloudConnectionTicket) {
    if (ticket.epoch !== epoch) return;
    let active = connecting.get(ticket.publicId);
    if (!active) {
      active = new Set();
      connecting.set(ticket.publicId, active);
    }
    active.add(ticket);
    watched();
  }

  function unmarkConnecting(ticket: CloudConnectionTicket) {
    const active = connecting.get(ticket.publicId);
    if (!active || !active.delete(ticket)) return;
    if (active.size === 0) connecting.delete(ticket.publicId);
    watched();
  }

  function register(ticket: CloudConnectionTicket, registration: BearerConnectionRegistration) {
    const current = assertAccess(ticket);
    if (new URL(registration.profile.httpBaseUrl).origin !== new URL(ticket.t3Url).origin) {
      throw new Error("The paired address does not match the sandbox.");
    }
    const name = current.environments.find(
      (environment) => environment.publicId === ticket.publicId,
    )?.name;
    selections.remember(
      {
        userId: current.userId,
        workspacePublicId: current.workspacePublicId,
        publicId: ticket.publicId,
      },
      name ?? registration.target.label,
    );
    connected.set(ticket.publicId, {
      ticket,
      registration: name === undefined ? registration : named(registration, name),
    });
    connecting.delete(ticket.publicId);
    changed();
    watched();
  }

  /** The saved sandboxes of the current workspace that are running and not connected yet. */
  function reconnectable(saved: readonly CloudConnectionSelection[]) {
    if (scope === null) return [];
    const current = scope;
    return saved.filter(
      (selection) =>
        selection.userId === current.userId &&
        selection.workspacePublicId === current.workspacePublicId &&
        !connected.has(selection.publicId) &&
        current.environments.some(
          (environment) =>
            environment.publicId === selection.publicId &&
            environment.status === "running" &&
            environment.t3Url &&
            environment.serverStartedAt === undefined &&
            environment.serverConfigured !== false,
        ),
    );
  }

  /** Disconnects sandboxes removed from the workspace or hidden on this device elsewhere. */
  function pruneUnselected(selected: readonly CloudConnectionSelection[]) {
    if (scope === null) return;
    const current = scope;
    const kept = new Set(
      selected
        .filter(
          (selection) =>
            selection.userId === current.userId &&
            selection.workspacePublicId === current.workspacePublicId,
        )
        .map((selection) => selection.publicId),
    );
    let updated = false;
    for (const publicId of connected.keys()) {
      if (!kept.has(publicId)) {
        connected.delete(publicId);
        updated = true;
      }
    }
    if (updated) {
      syncSandboxIds();
      changed();
      watched();
    }
  }

  function subscribe(watcher: () => void) {
    watchers.add(watcher);
    return () => {
      watchers.delete(watcher);
    };
  }

  /** Connected sandboxes with their active credential lifetimes, stable until the set or credentials change. */
  function connectedEntries() {
    return connectedSnapshot;
  }

  /** Connected sandboxes whose DPoP session is within `leadMs` of expiring at `nowMs`. */
  function dueForRefresh(nowMs: number, leadMs: number): readonly ConnectedCloudSandbox[] {
    return connectedSnapshot.filter(
      (entry) => entry.expiresAtEpochMs !== null && entry.expiresAtEpochMs - leadMs <= nowMs,
    );
  }

  /** Earliest epoch ms when any connected sandbox should proactively re-pair, or null if none. */
  function nextRefreshAt(leadMs: number): number | null {
    let earliest: number | null = null;
    for (const entry of connectedSnapshot) {
      if (entry.expiresAtEpochMs === null) continue;
      const target = entry.expiresAtEpochMs - leadMs;
      if (earliest === null || target < earliest) earliest = target;
    }
    return earliest;
  }

  /** The connected environment for a sandbox, for callers that disconnect it or show its state. */
  function connectedEnvironmentId(publicId: string) {
    return connected.get(publicId)?.registration.target.environmentId;
  }

  /** Environment ids for all workspace sandboxes (connected or not); the same array until the set changes. */
  function sandboxEnvironmentIds() {
    return sandboxIds;
  }

  /** The sandbox behind a connected environment, as the workspace last reported it. */
  function connectedSandbox(environmentId: string) {
    for (const [publicId, { registration }] of connected) {
      if (registration.target.environmentId !== environmentId) continue;
      return scope?.environments.find((environment) => environment.publicId === publicId);
    }
    return undefined;
  }

  /** The workspace sandbox matching `environmentId` (connected or not), if any. */
  function sandboxForEnvironment(environmentId: string) {
    return (
      connectedSandbox(environmentId) ??
      scope?.environments.find((environment) => environment.publicId === environmentId)
    );
  }

  const registrations = Stream.callback<readonly PlatformConnectionRegistration[]>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => Queue.offerUnsafe(queue, snapshot());
        listeners.add(listener);
        listener();
        return listener;
      }),
      (listener) =>
        Effect.sync(() => {
          listeners.delete(listener);
        }),
    ).pipe(Effect.asVoid),
  );

  /**
   * Resolves `true` once the sandbox is disconnected, and for "everywhere" once the workspace has
   * saved its removal. A failed save reconnects the sandbox locally and rejects.
   */
  async function disconnect(
    environmentId: string,
    disconnectScope: CloudDisconnectScope,
  ): Promise<boolean> {
    const current = scope;
    if (current === null) return false;
    for (const [publicId, value] of connected) {
      if (value.registration.target.environmentId !== environmentId) continue;
      const selection = {
        userId: current.userId,
        workspacePublicId: current.workspacePublicId,
        publicId,
      };
      const removal = disconnectScope === "everywhere" ? selections.forget(selection) : undefined;
      if (disconnectScope === "this-device") selections.hide(selection);
      connected.delete(publicId);
      changed();
      watched();
      if (removal === undefined) return true;
      try {
        await removal;
      } catch (cause) {
        if (!connected.has(publicId) && permitted(value.ticket)) {
          connected.set(publicId, value);
          changed();
          watched();
        }
        throw cause;
      }
      return true;
    }
    return false;
  }

  function withLocalConnections<E, R>(
    local: Stream.Stream<readonly PlatformConnectionRegistration[], E, R>,
  ) {
    return Stream.zipLatestWith(local, registrations, (local, cloud) => [...local, ...cloud]);
  }

  /** The workspace whose sandbox list is currently loaded, or null while loading or signed out. */
  function scopeWorkspacePublicId() {
    return scope?.workspacePublicId ?? null;
  }

  /** Whether a connect or reconnect attempt is currently in flight for `environmentId`. */
  function isConnecting(environmentId: string) {
    return connecting.has(environmentId);
  }

  return {
    setScope,
    begin,
    markConnecting,
    unmarkConnecting,
    assertAccess,
    register,
    reconnectable,
    pruneUnselected,
    subscribe,
    connectedEntries,
    dueForRefresh,
    nextRefreshAt,
    connectedEnvironmentId,
    connectedSandbox,
    sandboxForEnvironment,
    sandboxEnvironmentIds,
    scopeWorkspacePublicId,
    isConnecting,
    disconnect,
    withLocalConnections,
  };
}
