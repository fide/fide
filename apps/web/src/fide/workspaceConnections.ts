import type { HiddenEnvironments } from "./hiddenEnvironments";

export type WorkspaceConnectionKind = "relay" | "sandbox";

/** An environment the user wants connected in a workspace, as the Fide backend stores it. */
export interface SavedWorkspaceConnection {
  readonly kind: WorkspaceConnectionKind;
  /** A relay environment id, or a sandbox's public id. */
  readonly id: string;
  readonly label: string;
  readonly addedAt: number;
}

export interface WorkspaceConnectionWriter {
  readonly add: (input: {
    readonly workspacePublicId: string;
    readonly kind: WorkspaceConnectionKind;
    readonly id: string;
    readonly label: string;
  }) => Promise<unknown>;
  readonly remove: (input: {
    readonly workspacePublicId: string;
    readonly kind: WorkspaceConnectionKind;
    readonly id: string;
  }) => Promise<unknown>;
  readonly rename: (input: {
    readonly workspacePublicId: string;
    readonly kind: WorkspaceConnectionKind;
    readonly id: string;
    readonly label: string;
  }) => Promise<unknown>;
  /** Shows a failed background save to the user. */
  readonly reportFailure: (title: string, cause: unknown) => void;
}

export interface WorkspaceConnectionScope {
  readonly userId: string;
  readonly workspacePublicId: string;
  readonly saved: readonly SavedWorkspaceConnection[];
  readonly writer: WorkspaceConnectionWriter;
}

export interface WorkspaceConnectionSnapshot {
  readonly userId: string;
  readonly workspacePublicId: string;
  /** The backend's list with this client's unconfirmed adds and removes applied. */
  readonly saved: readonly SavedWorkspaceConnection[];
  /** `kind:id` keys hidden on this device. */
  readonly hidden: ReadonlySet<string>;
  /** `kind:id` keys with an in-flight local catalog command; reconciliation leaves them alone. */
  readonly held: ReadonlySet<string>;
}

export const connectionKey = (kind: WorkspaceConnectionKind, id: string) => `${kind}:${id}`;

/**
 * The signed-in user's saved connections for the active workspace, and which of them this device
 * hides. Saved connections come from the backend; a change made here applies at once and stays
 * applied until the backend's list reflects it, so reconciliation never undoes a click.
 */
export function createWorkspaceConnections(hidden: HiddenEnvironments) {
  let scope: WorkspaceConnectionScope | null = null;
  let snapshot: WorkspaceConnectionSnapshot | null = null;
  const pendingAdds = new Map<string, SavedWorkspaceConnection>();
  const pendingRemoves = new Set<string>();
  const held = new Map<string, number>();
  const listeners = new Set<() => void>();

  function recompute() {
    if (scope === null) {
      snapshot = null;
    } else {
      const merged = new Map<string, SavedWorkspaceConnection>();
      for (const row of scope.saved) merged.set(connectionKey(row.kind, row.id), row);
      for (const [key, row] of pendingAdds) merged.set(key, row);
      for (const key of pendingRemoves) merged.delete(key);
      snapshot = {
        userId: scope.userId,
        workspacePublicId: scope.workspacePublicId,
        saved: [...merged.values()],
        hidden: new Set(
          hidden
            .list(scope.userId, scope.workspacePublicId)
            .map((entry) => connectionKey(entry.kind, entry.id)),
        ),
        held: new Set(held.keys()),
      };
    }
    for (const listener of listeners) listener();
  }

  function setScope(next: WorkspaceConnectionScope | null) {
    if (next?.userId !== scope?.userId || next?.workspacePublicId !== scope?.workspacePublicId) {
      pendingAdds.clear();
      pendingRemoves.clear();
    } else if (next !== null) {
      const listed = new Set(next.saved.map((row) => connectionKey(row.kind, row.id)));
      for (const key of pendingAdds.keys()) if (listed.has(key)) pendingAdds.delete(key);
      for (const key of pendingRemoves) if (!listed.has(key)) pendingRemoves.delete(key);
    }
    scope = next;
    recompute();
  }

  function requireScope() {
    if (scope === null) {
      throw new Error("Sign in to a Fide workspace before changing its connected environments.");
    }
    return scope;
  }

  async function add(kind: WorkspaceConnectionKind, id: string, label: string) {
    const current = requireScope();
    const key = connectionKey(kind, id);
    pendingRemoves.delete(key);
    pendingAdds.set(key, { kind, id, label, addedAt: Date.now() });
    hidden.show({ userId: current.userId, workspacePublicId: current.workspacePublicId, kind, id });
    recompute();
    try {
      await current.writer.add({ workspacePublicId: current.workspacePublicId, kind, id, label });
    } catch (cause) {
      if (scope?.workspacePublicId === current.workspacePublicId) {
        pendingAdds.delete(key);
        recompute();
      }
      throw cause;
    }
  }

  async function remove(kind: WorkspaceConnectionKind, id: string) {
    const current = requireScope();
    const key = connectionKey(kind, id);
    pendingAdds.delete(key);
    pendingRemoves.add(key);
    hidden.show({ userId: current.userId, workspacePublicId: current.workspacePublicId, kind, id });
    recompute();
    try {
      await current.writer.remove({ workspacePublicId: current.workspacePublicId, kind, id });
    } catch (cause) {
      if (scope?.workspacePublicId === current.workspacePublicId) {
        pendingRemoves.delete(key);
        recompute();
      }
      throw cause;
    }
  }

  /** Runs a save that no caller awaits, reporting its failure instead of dropping it. */
  function inBackground(title: string, save: Promise<void>) {
    const current = requireScope();
    save.catch((cause: unknown) => current.writer.reportFailure(title, cause));
  }

  function rename(kind: WorkspaceConnectionKind, id: string, label: string) {
    const current = requireScope();
    return current.writer.rename({ workspacePublicId: current.workspacePublicId, kind, id, label });
  }

  function setHidden(kind: WorkspaceConnectionKind, id: string, value: boolean) {
    const current = requireScope();
    const entry = {
      userId: current.userId,
      workspacePublicId: current.workspacePublicId,
      kind,
      id,
    };
    if (value) hidden.hide(entry);
    else hidden.show(entry);
    recompute();
  }

  /**
   * Pauses reconciliation for one connection while a local catalog command saves and applies it,
   * so reconciliation does not race the command's own catalog update.
   */
  function hold(kind: WorkspaceConnectionKind, id: string): () => void {
    const key = connectionKey(kind, id);
    held.set(key, (held.get(key) ?? 0) + 1);
    recompute();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (held.get(key) ?? 1) - 1;
      if (remaining <= 0) held.delete(key);
      else held.set(key, remaining);
      recompute();
    };
  }

  return {
    setScope,
    /** Re-reads the hidden list, after another tab changed it. */
    refreshHidden: recompute,
    current: () => snapshot,
    isSaved: (kind: WorkspaceConnectionKind, id: string) =>
      snapshot?.saved.some((row) => row.kind === kind && row.id === id) ?? false,
    isHidden: (kind: WorkspaceConnectionKind, id: string) =>
      snapshot?.hidden.has(connectionKey(kind, id)) ?? false,
    add,
    remove,
    rename,
    inBackground,
    hold,
    hide: (kind: WorkspaceConnectionKind, id: string) => setHidden(kind, id, true),
    show: (kind: WorkspaceConnectionKind, id: string) => setHidden(kind, id, false),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type WorkspaceConnections = ReturnType<typeof createWorkspaceConnections>;

/**
 * Reconciles this device's relay routes with the saved list: registers saved, unhidden, registered
 * entries and removes unsaved or deregistered relay routes (so deregistered ones surface as
 * Missing). Skips held IDs while local catalog commands are in flight and leaves hidden ones off.
 */
export function planRelayReconciliation(input: {
  readonly snapshot: WorkspaceConnectionSnapshot;
  readonly relayEnvironmentIds: Iterable<string>;
  /** Saved relay IDs the relay has confirmed are no longer registered in this workspace. */
  readonly unregisteredRelayIds?: ReadonlySet<string>;
}): {
  readonly register: readonly SavedWorkspaceConnection[];
  readonly removeRoutes: readonly string[];
} {
  const saved = new Map(
    input.snapshot.saved.filter((row) => row.kind === "relay").map((row) => [row.id, row]),
  );
  const registered = new Set(input.relayEnvironmentIds);
  const isHeld = (id: string) => input.snapshot.held.has(connectionKey("relay", id));
  const isUnregistered = (id: string) => input.unregisteredRelayIds?.has(id) ?? false;
  return {
    register: [...saved.values()].filter(
      (row) =>
        !isHeld(row.id) &&
        !registered.has(row.id) &&
        !input.snapshot.hidden.has(connectionKey("relay", row.id)) &&
        !isUnregistered(row.id),
    ),
    removeRoutes: [...registered].filter(
      (id) => !isHeld(id) && (!saved.has(id) || isUnregistered(id)),
    ),
  };
}
