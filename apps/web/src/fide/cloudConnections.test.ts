import { describe, expect, it } from "@effect/vitest";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  DpopConnectionCredential,
  type PlatformConnectionRegistration,
  PrimaryConnectionRegistration,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  createCloudConnections,
  type CloudConnectionSelection,
  type CloudConnectionScope,
} from "./cloudConnections";

function setup(options: { readonly forgetFailure?: Error } = {}) {
  const selected: CloudConnectionSelection[] = [];
  const hidden: CloudConnectionSelection[] = [];
  const labels: string[] = [];
  const connections = createCloudConnections({
    remember: (value, label) => {
      labels.push(label);
      const index = selected.findIndex(
        (entry) =>
          entry.publicId === value.publicId &&
          entry.userId === value.userId &&
          entry.workspacePublicId === value.workspacePublicId,
      );
      if (index !== -1) selected.splice(index, 1);
      selected.push(value);
    },
    forget: async (value) => {
      if (options.forgetFailure !== undefined) throw options.forgetFailure;
      const index = selected.findIndex(
        (entry) =>
          entry.publicId === value.publicId &&
          entry.userId === value.userId &&
          entry.workspacePublicId === value.workspacePublicId,
      );
      if (index !== -1) selected.splice(index, 1);
    },
    hide: (value) => {
      hidden.push(value);
    },
  });
  const scope: CloudConnectionScope = {
    sessionId: "session-a",
    userId: "user-a",
    workspacePublicId: "workspace-a",
    environments: [
      {
        publicId: "cloud-a",
        name: "Sandbox",
        status: "running",
        serverConfigured: true,
        t3Url: "https://sandbox.example.test",
        hostKind: "e2b",
        autoPauseMode: "fixed",
        canForget: false,
        sandboxRecorded: true,
        accessMode: "shared",
        isOwner: true,
        canConnect: true,
        adminLifecycleOnly: false,
      },
    ],
  };
  const target = new BearerConnectionTarget({
    environmentId: EnvironmentId.make("machine-a"),
    connectionId: "cloud-connection",
    label: "Sandbox",
  });
  const registration = new BearerConnectionRegistration({
    target,
    profile: new BearerConnectionProfile({
      environmentId: target.environmentId,
      connectionId: target.connectionId,
      label: target.label,
      httpBaseUrl: "https://sandbox.example.test",
      wsBaseUrl: "wss://sandbox.example.test",
    }),
    credential: new BearerConnectionCredential({ token: "test-bearer" }),
  });
  return { connections, selected, hidden, labels, scope, registration };
}

describe("Fide cloud connection access", () => {
  it("starts closed and rejects pairing unless the running environment belongs to the current workspace", () => {
    const { connections, scope } = setup();
    expect(() => connections.begin("cloud-a", "workspace-a")).toThrow("Sign in");
    connections.setScope(scope);
    expect(() => connections.begin("cloud-a", "workspace-b")).toThrow("owning workspace");
    expect(() => connections.begin("other-cloud", "workspace-a")).toThrow("owning workspace");
    connections.setScope({
      ...scope,
      environments: scope.environments.map((e) => ({ ...e, status: "paused" })),
    });
    expect(() => connections.begin("cloud-a", "workspace-a")).toThrow("running");
  });

  it("rejects late pairing after sign-out, workspace changes, and session replacement", () => {
    for (const transition of ["signout", "workspace", "session", "account"] as const) {
      const { connections, scope, registration } = setup();
      connections.setScope(scope);
      const ticket = connections.begin("cloud-a", "workspace-a");
      connections.setScope(
        transition === "signout"
          ? null
          : {
              ...scope,
              ...(transition === "workspace" ? { workspacePublicId: "workspace-b" } : {}),
              ...(transition === "session" ? { sessionId: "session-b" } : {}),
              ...(transition === "account" ? { userId: "user-b" } : {}),
            },
      );
      connections.setScope(scope);
      expect(() => connections.register(ticket, registration)).toThrow("Cloud access changed");
    }
  });

  it("only remembers non-secret selections for the owning account and workspace", () => {
    const { connections, scope, registration, selected, labels } = setup();
    connections.setScope(scope);
    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    expect(labels).toEqual(["Sandbox"]);
    expect(selected).toEqual([
      { userId: "user-a", workspacePublicId: "workspace-a", publicId: "cloud-a" },
    ]);
    expect(connections.reconnectable(selected)).toEqual([]);
    connections.setScope(null);
    expect(connections.reconnectable(selected)).toEqual([]);
    connections.setScope({ ...scope, userId: "user-b" });
    expect(connections.reconnectable(selected)).toEqual([]);
    connections.setScope({ ...scope, workspacePublicId: "workspace-b" });
    expect(connections.reconnectable(selected)).toEqual([]);
    // Wait for provisioning/relaunch to finish before attempting pairing.create.
    connections.setScope({
      ...scope,
      environments: [{ ...scope.environments[0]!, serverStartedAt: 1_700_000_000_000 }],
    });
    expect(connections.reconnectable(selected)).toEqual([]);
    connections.setScope({
      ...scope,
      environments: [{ ...scope.environments[0]!, serverConfigured: false }],
    });
    expect(connections.reconnectable(selected)).toEqual([]);
    connections.setScope(scope);
    expect(connections.reconnectable(selected)).toEqual(selected);
  });

  it.effect(
    "removes active registrations on sign-out, workspace changes, and lost environment access",
    () =>
      Effect.gen(function* () {
        for (const transition of ["signout", "workspace", "removed", "paused", "url"] as const) {
          const { connections, scope, registration } = setup();
          connections.setScope(scope);
          const snapshots: (readonly PlatformConnectionRegistration[])[] = [];
          const local = new PrimaryConnectionRegistration({
            target: new PrimaryConnectionTarget({
              environmentId: EnvironmentId.make("local"),
              label: "My computer",
              httpBaseUrl: "https://local.example.test",
              wsBaseUrl: "wss://local.example.test",
            }),
          });
          yield* connections.withLocalConnections(Stream.succeed([local])).pipe(
            Stream.take(3),
            Stream.runForEach((snapshot) =>
              Effect.sync(() => {
                snapshots.push(snapshot);
                if (snapshots.length === 1)
                  connections.register(connections.begin("cloud-a", "workspace-a"), registration);
                if (snapshots.length === 2)
                  connections.setScope(
                    transition === "signout"
                      ? null
                      : {
                          ...scope,
                          ...(transition === "workspace"
                            ? { workspacePublicId: "workspace-b" }
                            : {}),
                          environments:
                            transition === "removed"
                              ? []
                              : scope.environments.map((environment) => ({
                                  ...environment,
                                  ...(transition === "paused" ? { status: "paused" as const } : {}),
                                  ...(transition === "url"
                                    ? { t3Url: "https://replacement.example.test" }
                                    : {}),
                                })),
                        },
                  );
              }),
            ),
          );
          expect(snapshots).toEqual([[local], [local, registration], [local]]);
        }
      }),
  );

  it("names the connection after its sandbox, follows renames, and reports what is connected", () => {
    const { connections, scope, registration } = setup();
    const renamed = (name: string) => ({
      ...scope,
      environments: scope.environments.map((environment) => ({ ...environment, name })),
    });
    let notified = 0;
    const unsubscribe = connections.subscribe(() => {
      notified += 1;
    });
    connections.setScope(renamed("Build box"));
    expect(connections.connectedEnvironmentId("cloud-a")).toBeUndefined();
    const environmentId = registration.target.environmentId;
    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    expect(connections.connectedEnvironmentId("cloud-a")).toBe(environmentId);
    expect(connections.connectedSandbox(environmentId)?.name).toBe("Build box");
    expect(notified).toBe(2);

    connections.setScope(renamed("Release box"));
    expect(connections.connectedSandbox(environmentId)?.name).toBe("Release box");
    expect(notified).toBe(3);

    connections.setScope(null);
    expect(connections.connectedEnvironmentId("cloud-a")).toBeUndefined();
    expect(connections.connectedSandbox(environmentId)).toBeUndefined();
    unsubscribe();
  });

  it("forgetting a cloud connection stops future reconnection and leaves unrelated connections alone", async () => {
    const { connections, scope, registration, selected } = setup();
    connections.setScope(scope);
    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    expect(await connections.disconnect("manual-environment", "everywhere")).toBe(false);
    expect(selected).toHaveLength(1);
    expect(await connections.disconnect(registration.target.environmentId, "everywhere")).toBe(
      true,
    );
    expect(selected).toEqual([]);
    expect(connections.reconnectable(selected)).toEqual([]);
  });

  it("a failed removal from the workspace reconnects the sandbox and rejects", async () => {
    const failure = new Error("Workspace unavailable");
    const { connections, scope, registration, selected } = setup({ forgetFailure: failure });
    connections.setScope(scope);
    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    await expect(
      connections.disconnect(registration.target.environmentId, "everywhere"),
    ).rejects.toBe(failure);
    expect(connections.connectedEnvironmentId("cloud-a")).toBe(registration.target.environmentId);
    expect(selected).toHaveLength(1);
  });

  it("hiding a cloud connection on this device keeps its saved selection", async () => {
    const { connections, scope, registration, selected, hidden } = setup();
    connections.setScope(scope);
    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    expect(await connections.disconnect(registration.target.environmentId, "this-device")).toBe(
      true,
    );
    expect(selected).toHaveLength(1);
    expect(hidden).toEqual([
      { userId: "user-a", workspacePublicId: "workspace-a", publicId: "cloud-a" },
    ]);
    expect(connections.connectedEnvironmentId("cloud-a")).toBeUndefined();
  });

  it("prunes connected sandboxes removed from the saved list on another browser", () => {
    const { connections, scope, registration, selected } = setup();
    connections.setScope(scope);
    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    expect(connections.connectedEnvironmentId("cloud-a")).toBe(registration.target.environmentId);

    // Keeps it while it remains selected for this user and workspace.
    connections.pruneUnselected(selected);
    expect(connections.connectedEnvironmentId("cloud-a")).toBe(registration.target.environmentId);

    // Drops it once removed from the workspace's saved list (or hidden in another tab).
    let notified = 0;
    const unsubscribe = connections.subscribe(() => {
      notified += 1;
    });
    connections.pruneUnselected([]);
    expect(connections.connectedEnvironmentId("cloud-a")).toBeUndefined();
    expect(notified).toBe(1);
    unsubscribe();
  });

  it("rejects a pairing registration from a different address", () => {
    const { connections, scope, registration } = setup();
    connections.setScope({
      ...scope,
      environments: scope.environments.map((e) => ({ ...e, t3Url: "https://other.example.test" })),
    });
    expect(() =>
      connections.register(connections.begin("cloud-a", "workspace-a"), registration),
    ).toThrow("paired address");
  });

  it("lists all workspace sandbox ids whether connected or paused and keeps stable references", () => {
    const { connections, scope, registration } = setup();
    const initial = connections.sandboxEnvironmentIds();
    expect(initial).toEqual([]);

    const withPaused: CloudConnectionScope = {
      ...scope,
      environments: [
        ...scope.environments,
        {
          publicId: "cloud-paused",
          name: "Paused sandbox",
          status: "paused",
          serverConfigured: true,
          hostKind: "sprites",
          autoPauseMode: "fixed",
          canForget: false,
          sandboxRecorded: true,
          accessMode: "shared",
          isOwner: true,
          canConnect: true,
          adminLifecycleOnly: false,
        },
      ],
    };
    connections.setScope(withPaused);
    const beforeConnect = connections.sandboxEnvironmentIds();
    expect(beforeConnect).toEqual(["cloud-a", "cloud-paused"]);

    // Unrelated updates preserve array identity for useSyncExternalStore.
    connections.setScope({
      ...withPaused,
      environments: withPaused.environments.map((e) => ({ ...e, name: `${e.name} v2` })),
    });
    expect(connections.sandboxEnvironmentIds()).toBe(beforeConnect);

    // Connecting adds a distinct environmentId if the sandbox wasn't ID-aligned.
    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    expect(connections.sandboxEnvironmentIds()).toEqual(["cloud-a", "cloud-paused", "machine-a"]);

    // Pausing drops the connected id but keeps the workspace sandbox publicIds.
    connections.setScope({
      ...withPaused,
      environments: withPaused.environments.map((e) => ({ ...e, status: "paused" })),
    });
    expect(connections.sandboxEnvironmentIds()).toEqual(["cloud-a", "cloud-paused"]);

    // Aligned connections do not duplicate publicId.
    const alignedRegistration = new BearerConnectionRegistration({
      target: new BearerConnectionTarget({
        ...registration.target,
        environmentId: EnvironmentId.make("cloud-a"),
      }),
      profile: new BearerConnectionProfile({
        ...registration.profile,
        environmentId: EnvironmentId.make("cloud-a"),
      }),
      credential: registration.credential,
    });
    connections.setScope(withPaused);
    const beforeAligned = connections.sandboxEnvironmentIds();
    connections.register(connections.begin("cloud-a", "workspace-a"), alignedRegistration);
    expect(connections.sandboxEnvironmentIds()).toEqual(["cloud-a", "cloud-paused"]);
    expect(connections.sandboxEnvironmentIds()).toBe(beforeAligned);

    // Signing out clears all sandbox ids.
    connections.setScope(null);
    expect(connections.sandboxEnvironmentIds()).toEqual([]);
  });

  it("looks up workspace sandboxes by publicId or connected environmentId", () => {
    const { connections, scope, registration } = setup();
    connections.setScope({
      ...scope,
      environments: [
        ...scope.environments,
        {
          publicId: "cloud-paused",
          name: "Paused box",
          status: "paused",
          serverConfigured: true,
          hostKind: "sprites",
          autoPauseMode: "fixed",
          canForget: false,
          sandboxRecorded: true,
          accessMode: "shared",
          isOwner: true,
          canConnect: true,
          adminLifecycleOnly: false,
        },
      ],
    });
    expect(connections.sandboxForEnvironment("cloud-paused")?.name).toBe("Paused box");
    expect(connections.sandboxForEnvironment("machine-a")).toBeUndefined();

    connections.register(connections.begin("cloud-a", "workspace-a"), registration);
    expect(connections.sandboxForEnvironment("machine-a")?.name).toBe("Sandbox");
  });

  it("tracks workspace scope readiness and in-flight sandbox connect attempts", () => {
    const { connections, scope, registration } = setup();
    expect(connections.scopeWorkspacePublicId()).toBeNull();
    expect(connections.isConnecting("cloud-a")).toBe(false);

    connections.setScope(scope);
    expect(connections.scopeWorkspacePublicId()).toBe("workspace-a");

    const ticket = connections.begin("cloud-a", "workspace-a");
    connections.markConnecting(ticket);
    expect(connections.isConnecting("cloud-a")).toBe(true);

    connections.unmarkConnecting(ticket);
    expect(connections.isConnecting("cloud-a")).toBe(false);

    const nextTicket = connections.begin("cloud-a", "workspace-a");
    connections.markConnecting(nextTicket);
    expect(connections.isConnecting("cloud-a")).toBe(true);
    connections.register(nextTicket, registration);
    expect(connections.isConnecting("cloud-a")).toBe(false);

    const staleTicket = connections.begin("cloud-a", "workspace-a");
    connections.markConnecting(staleTicket);
    connections.setScope({ ...scope, workspacePublicId: "workspace-b" });
    expect(connections.scopeWorkspacePublicId()).toBe("workspace-b");
    expect(connections.isConnecting("cloud-a")).toBe(false);
  });

  it("tracks DPoP sandbox credential expiry and updates deadlines when re-paired", () => {
    const { connections, scope, registration } = setup();
    connections.setScope(scope);
    expect(connections.connectedEntries()).toEqual([]);
    expect(connections.nextRefreshAt(5 * 60_000)).toBeNull();

    const firstExpiry = 1_700_000_000_000 + 60 * 60_000;
    const dpopFirst = new BearerConnectionRegistration({
      target: registration.target,
      profile: registration.profile,
      credential: new DpopConnectionCredential({
        accessToken: "dpop-token-1",
        expiresAtEpochMs: firstExpiry,
      }),
    });
    connections.register(connections.begin("cloud-a", "workspace-a"), dpopFirst);

    expect(connections.connectedEntries()).toEqual([
      {
        publicId: "cloud-a",
        workspacePublicId: "workspace-a",
        environmentId: registration.target.environmentId,
        credentialKey: "dpop-token-1",
        expiresAtEpochMs: firstExpiry,
      },
    ]);
    expect(connections.nextRefreshAt(5 * 60_000)).toBe(firstExpiry - 5 * 60_000);
    expect(connections.dueForRefresh(firstExpiry - 6 * 60_000, 5 * 60_000)).toEqual([]);
    expect(connections.dueForRefresh(firstExpiry - 5 * 60_000, 5 * 60_000)).toHaveLength(1);

    // Re-pairing updates the stored credential key and pushes the refresh deadline forward.
    const secondExpiry = firstExpiry + 60 * 60_000;
    const dpopSecond = new BearerConnectionRegistration({
      target: registration.target,
      profile: registration.profile,
      credential: new DpopConnectionCredential({
        accessToken: "dpop-token-2",
        expiresAtEpochMs: secondExpiry,
      }),
    });
    connections.register(connections.begin("cloud-a", "workspace-a"), dpopSecond);

    expect(connections.connectedEntries()[0]).toMatchObject({
      credentialKey: "dpop-token-2",
      expiresAtEpochMs: secondExpiry,
    });
    expect(connections.dueForRefresh(firstExpiry - 5 * 60_000, 5 * 60_000)).toEqual([]);
    expect(connections.nextRefreshAt(5 * 60_000)).toBe(secondExpiry - 5 * 60_000);
  });
});
