import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { gatewayClient } from "./gatewayClient";
import { describe, expect, it, vi } from "@effect/vitest";

import type { GatewayError, GatewayResult } from "./gatewayClient";
import {
  combineAccounts,
  combineConnections,
  combineDirectory,
  queriesForSession,
} from "./gatewayQueries";
import type {
  GatewayAccountDetail,
  GatewayResourceAccount,
  GatewayResourceDirectory,
} from "./gatewaySchemas";

function makeAccount(id: string): GatewayResourceAccount {
  return {
    account: {
      id,
      provider: "github",
      method: "oauth",
      label: id,
      description: null,
      owner: "user_1",
      createdAt: "2026-12-15T00:00:00.000Z",
    },
    provider: { id: "github", definition: { name: "GitHub", auth: {} } },
  };
}

function directory(accounts: readonly GatewayResourceAccount[] = []): GatewayResourceDirectory {
  return { pendingApp: false, apps: [], accounts };
}

function ok<T>(data: T): GatewayResult<T> {
  return { ok: true, data };
}

function fail(error: GatewayError): { readonly ok: false; readonly error: GatewayError } {
  return { ok: false, error };
}

const forbidden: GatewayError = { kind: "forbidden", status: 403, message: "members only" };
const expired: GatewayError = { kind: "unauthenticated", status: 401, message: "expired" };

describe("combineDirectory", () => {
  it("merges the managed view so admins see apps they manage but cannot use", () => {
    const result = combineDirectory(
      ok(directory([makeAccount("acc_1")])),
      ok(directory([makeAccount("acc_1"), makeAccount("acc_2")])),
      ok([]),
    );
    expect(result.ok && result.data.resources.accounts.map((a) => a.account.id)).toEqual([
      "acc_1",
      "acc_2",
    ]);
  });

  it("falls back to the available view when a member cannot read the managed one", () => {
    const result = combineDirectory(
      ok(directory([makeAccount("acc_1")])),
      fail(forbidden),
      fail(forbidden),
    );
    expect(result).toEqual({
      ok: true,
      data: { resources: directory([makeAccount("acc_1")]), catalog: [] },
    });
  });

  it("fails when an optional read says the session expired", () => {
    expect(combineDirectory(ok(directory()), fail(expired), ok([]))).toEqual(fail(expired));
    expect(combineDirectory(ok(directory()), ok(directory()), fail(expired))).toEqual(
      fail(expired),
    );
  });

  it("fails with the available view's error first", () => {
    expect(combineDirectory(fail(forbidden), fail(expired), ok([]))).toEqual(fail(forbidden));
  });
});

describe("combineAccounts", () => {
  it("leaves out accounts whose details fail", () => {
    const detail = { canManage: true } as GatewayAccountDetail;
    const result = combineAccounts(
      { resources: directory([makeAccount("acc_1"), makeAccount("acc_2")]), catalog: [] },
      [fail(forbidden), ok(detail)],
    );
    expect(result.ok && [...result.data.detailsById.keys()]).toEqual(["acc_2"]);
  });
});

describe("combineConnections", () => {
  it("fails if either read fails", () => {
    expect(combineConnections(fail(expired), ok(directory()), ok([]))).toEqual(fail(expired));
    expect(combineConnections(ok([]), fail(forbidden), ok([]))).toEqual(fail(forbidden));
    expect(combineConnections(ok([]), ok(directory()), ok([]))).toEqual(
      ok({ connections: [], resources: directory(), catalog: [] }),
    );
  });

  it("shows connections without icons when only the catalog fails", () => {
    expect(combineConnections(ok([]), ok(directory()), fail(forbidden))).toEqual(
      ok({ connections: [], resources: directory(), catalog: [] }),
    );
    expect(combineConnections(ok([]), ok(directory()), fail(expired))).toEqual(fail(expired));
  });
});

it.effect(
  "prefetches Apps through Accounts and shares reads only within the same workspace and session",
  () =>
    Effect.gen(function* () {
      const registry = AtomRegistry.make();
      const resources = vi.spyOn(gatewayClient, "listResources").mockResolvedValue(ok(directory()));
      const catalog = vi.spyOn(gatewayClient, "listCatalog").mockResolvedValue(ok([]));
      vi.spyOn(gatewayClient, "listMcpConnections").mockResolvedValue(ok([]));
      try {
        const queries = registry.get(queriesForSession("first"));
        yield* Effect.all(
          [
            AtomRegistry.getResult(registry, queries.gatewayAccountsAtom("alpha")),
            AtomRegistry.getResult(registry, queries.gatewayConnectionsAtom("alpha")),
          ],
          { concurrency: "unbounded" },
        );
        expect(registry.get(queries.gatewayDirectoryAtom("alpha"))).toMatchObject({
          _tag: "Success",
          waiting: false,
          value: { ok: true },
        });
        expect(resources).toHaveBeenCalledTimes(2);
        expect(catalog).toHaveBeenCalledTimes(1);
        yield* AtomRegistry.getResult(registry, queries.gatewayDirectoryAtom("beta"));
        const other = registry.get(queriesForSession("second"));
        yield* AtomRegistry.getResult(registry, other.gatewayDirectoryAtom("alpha"));
        expect(catalog.mock.calls.map(([id]) => id)).toEqual(["alpha", "beta", "alpha"]);
      } finally {
        registry.dispose();
        vi.restoreAllMocks();
      }
    }),
);

it.effect("keeps authorization environments separate across workspaces and sessions", () =>
  Effect.gen(function* () {
    const registry = AtomRegistry.make();
    const grants = vi
      .spyOn(gatewayClient, "listConnectedClients")
      .mockImplementation(async (workspace) =>
        ok({
          gatewayOrigin: "https://gateway.example",
          clients: [
            {
              id: "grant",
              name: "T3 Code",
              icon: null,
              connectedAt: "2026-12-20T00:00:00Z",
              lastActiveAt: null,
              access: { kind: "all" as const },
              environment: { id: workspace, label: workspace },
            },
          ],
        }),
      );
    try {
      for (const [session, workspace] of [
        ["one", "alpha"],
        ["one", "beta"],
        ["two", "alpha"],
      ] as const) {
        const queries = registry.get(queriesForSession(session));
        const result = yield* AtomRegistry.getResult(
          registry,
          queries.gatewayConnectedClientsAtom(workspace),
        );
        expect(result).toMatchObject({
          ok: true,
          data: { clients: [{ environment: { id: workspace } }] },
        });
      }
      expect(grants.mock.calls.map(([id]) => id)).toEqual(["alpha", "beta", "alpha"]);
    } finally {
      registry.dispose();
      grants.mockRestore();
    }
  }),
);
