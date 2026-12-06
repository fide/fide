import { describe, expect, it } from "vite-plus/test";

import {
  createHiddenEnvironments,
  type HiddenEnvironment,
  type HiddenEnvironmentStore,
} from "./hiddenEnvironments";
import {
  createWorkspaceConnections,
  planRelayReconciliation,
  type SavedWorkspaceConnection,
  type WorkspaceConnectionScope,
  type WorkspaceConnectionWriter,
} from "./workspaceConnections";

function memoryStore(): HiddenEnvironmentStore & { values: HiddenEnvironment[] } {
  const store = {
    values: [] as HiddenEnvironment[],
    read: () => store.values,
    write: (values: readonly HiddenEnvironment[]) => {
      store.values = [...values];
    },
  };
  return store;
}

function deferred() {
  let resolve!: () => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const relay = (id: string, label = id): SavedWorkspaceConnection => ({
  kind: "relay",
  id,
  label,
  addedAt: 1,
});

function setup() {
  const store = memoryStore();
  const connections = createWorkspaceConnections(createHiddenEnvironments(store));
  const writes = { add: deferred(), remove: deferred() };
  const writer: WorkspaceConnectionWriter = {
    add: () => writes.add.promise,
    remove: () => writes.remove.promise,
    rename: async () => undefined,
    reportFailure: () => undefined,
  };
  const scope = (
    saved: readonly SavedWorkspaceConnection[],
    workspacePublicId = "workspace-a",
  ): WorkspaceConnectionScope => ({ userId: "user-a", workspacePublicId, saved, writer });
  return { store, connections, writes, scope };
}

describe("workspace connections", () => {
  it("keeps an unconfirmed add until the backend lists it", async () => {
    const { connections, writes, scope } = setup();
    connections.setScope(scope([]));
    const adding = connections.add("relay", "env-a", "Laptop");
    expect(connections.isSaved("relay", "env-a")).toBe(true);
    // The backend answers before its list catches up; the add must not disappear meanwhile.
    writes.add.resolve();
    await adding;
    connections.setScope(scope([]));
    expect(connections.isSaved("relay", "env-a")).toBe(true);
    connections.setScope(scope([relay("env-a", "Laptop")]));
    connections.setScope(scope([]));
    expect(connections.isSaved("relay", "env-a")).toBe(false);
  });

  it("keeps an unconfirmed remove until the backend drops it", async () => {
    const { connections, writes, scope } = setup();
    connections.setScope(scope([relay("env-a")]));
    const removing = connections.remove("relay", "env-a");
    expect(connections.isSaved("relay", "env-a")).toBe(false);
    writes.remove.resolve();
    await removing;
    connections.setScope(scope([relay("env-a")]));
    expect(connections.isSaved("relay", "env-a")).toBe(false);
    connections.setScope(scope([]));
    connections.setScope(scope([relay("env-a")]));
    expect(connections.isSaved("relay", "env-a")).toBe(true);
  });

  it("rolls back a failed add and rethrows", async () => {
    const { connections, writes, scope } = setup();
    connections.setScope(scope([]));
    const adding = connections.add("relay", "env-a", "Laptop");
    writes.add.reject(new Error("refused"));
    await expect(adding).rejects.toThrow("refused");
    expect(connections.isSaved("relay", "env-a")).toBe(false);
  });

  it("drops unconfirmed changes when the workspace changes", () => {
    const { connections, scope } = setup();
    connections.setScope(scope([]));
    void connections.add("relay", "env-a", "Laptop");
    connections.setScope(scope([], "workspace-b"));
    expect(connections.isSaved("relay", "env-a")).toBe(false);
  });

  it("hides per workspace, and connecting again shows it", () => {
    const { connections, scope, store } = setup();
    connections.setScope(scope([relay("env-a")]));
    connections.hide("relay", "env-a");
    expect(connections.isHidden("relay", "env-a")).toBe(true);
    connections.setScope(scope([relay("env-a")], "workspace-b"));
    expect(connections.isHidden("relay", "env-a")).toBe(false);
    connections.setScope(scope([relay("env-a")]));
    expect(connections.isHidden("relay", "env-a")).toBe(true);
    void connections.add("relay", "env-a", "Laptop");
    expect(connections.isHidden("relay", "env-a")).toBe(false);
    expect(store.values).toEqual([]);
  });

  it("refuses changes outside a workspace", async () => {
    const { connections } = setup();
    await expect(connections.add("relay", "env-a", "Laptop")).rejects.toThrow(
      "Sign in to a Fide workspace",
    );
    expect(() => connections.hide("relay", "env-a")).toThrow("Sign in to a Fide workspace");
  });
});

describe("relay reconciliation", () => {
  const snapshot = (
    saved: SavedWorkspaceConnection[],
    hidden: string[] = [],
    held: string[] = [],
  ) => ({
    userId: "user-a",
    workspacePublicId: "workspace-a",
    saved,
    hidden: new Set(hidden),
    held: new Set(held),
  });

  it("registers saved environments and removes unsaved relay routes", () => {
    expect(
      planRelayReconciliation({
        snapshot: snapshot([relay("env-a"), relay("env-b")]),
        relayEnvironmentIds: ["env-b", "env-other-workspace"],
      }),
    ).toEqual({ register: [relay("env-a")], removeRoutes: ["env-other-workspace"] });
  });

  it("neither registers nor removes a hidden environment", () => {
    expect(
      planRelayReconciliation({
        snapshot: snapshot([relay("env-a"), relay("env-b")], ["relay:env-a", "relay:env-b"]),
        relayEnvironmentIds: ["env-b"],
      }),
    ).toEqual({ register: [], removeRoutes: [] });
  });

  it("skips a held environment while a local remove or add is in flight", async () => {
    const { connections, writes, scope } = setup();
    connections.setScope(scope([relay("env-a")]));
    const registered = new Set(["env-a"]);
    const reconciledRemoves: string[] = [];
    const reconciledAdds: string[] = [];

    connections.subscribe(() => {
      const current = connections.current();
      if (!current) return;
      const plan = planRelayReconciliation({
        snapshot: current,
        relayEnvironmentIds: registered,
      });
      for (const id of plan.removeRoutes) {
        reconciledRemoves.push(id);
        registered.delete(id);
      }
      for (const row of plan.register) {
        reconciledAdds.push(row.id);
        registered.add(row.id);
      }
    });

    // Local remove: hold prevents reconciliation from deleting env-a before the caller removes it.
    const releaseRemove = connections.hold("relay", "env-a");
    const removing = connections.remove("relay", "env-a");
    // Even if the backend list catches up before the mutation resolves, reconciliation stays paused.
    connections.setScope(scope([]));
    writes.remove.resolve();
    await removing;
    expect(reconciledRemoves).toEqual([]);
    expect(registered.has("env-a")).toBe(true);
    registered.delete("env-a");
    releaseRemove();
    expect(reconciledRemoves).toEqual([]);

    // Local add: hold prevents reconciliation from registering env-a before the caller registers it.
    const releaseAdd = connections.hold("relay", "env-a");
    const adding = connections.add("relay", "env-a", "Laptop");
    writes.add.resolve();
    await adding;
    expect(reconciledAdds).toEqual([]);
    expect(registered.has("env-a")).toBe(false);
    // Releasing without registering locally lets reconciliation converge immediately.
    releaseAdd();
    expect(reconciledAdds).toEqual(["env-a"]);
  });

  it("keeps nested holds active until every holder releases, and ignores repeat releases", () => {
    const { connections, scope } = setup();
    connections.setScope(scope([]));
    const releaseFirst = connections.hold("relay", "env-a");
    const releaseSecond = connections.hold("relay", "env-a");

    releaseFirst();
    releaseFirst();
    expect(
      planRelayReconciliation({
        snapshot: connections.current()!,
        relayEnvironmentIds: ["env-a"],
      }).removeRoutes,
    ).toEqual([]);

    releaseSecond();
    expect(
      planRelayReconciliation({
        snapshot: connections.current()!,
        relayEnvironmentIds: ["env-a"],
      }).removeRoutes,
    ).toEqual(["env-a"]);
  });

  it("skips registering and drops stale relay routes for environments unregistered on the relay", () => {
    const { connections, scope } = setup();
    connections.setScope(scope([relay("env-live"), relay("env-missing")]));

    const plan = planRelayReconciliation({
      snapshot: connections.current()!,
      relayEnvironmentIds: ["env-missing"],
      unregisteredRelayIds: new Set(["env-missing"]),
    });
    expect(plan.register.map((row) => row.id)).toEqual(["env-live"]);
    expect(plan.removeRoutes).toEqual(["env-missing"]);

    // Once re-linked on the relay, reconciliation registers it again.
    const relinked = planRelayReconciliation({
      snapshot: connections.current()!,
      relayEnvironmentIds: ["env-live"],
      unregisteredRelayIds: new Set(),
    });
    expect(relinked.register.map((row) => row.id)).toEqual(["env-missing"]);
    expect(relinked.removeRoutes).toEqual([]);
  });
});

describe("hidden environments", () => {
  it("fails loudly on invalid stored data", async () => {
    const { browserHiddenEnvironmentStore, HIDDEN_ENVIRONMENTS_KEY } =
      await import("./hiddenEnvironments");
    const storage = new Map<string, string>([[HIDDEN_ENVIRONMENTS_KEY, "{"]]);
    const original = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { localStorage: { getItem: (key: string) => storage.get(key) ?? null } },
    });
    try {
      expect(() => browserHiddenEnvironmentStore.read()).toThrow(HIDDEN_ENVIRONMENTS_KEY);
    } finally {
      Object.defineProperty(globalThis, "window", { configurable: true, value: original });
    }
  });

});
