import { useFide } from "../useFide";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { displayDirectory, mergeResourceDirectories } from "./gatewayApps.logic";
import {
  gatewayClient,
  type GatewayConnectedClients,
  type GatewayError,
  type GatewayResult,
} from "./gatewayClient";
import type {
  GatewayAccountDetail,
  GatewayCatalogEntry,
  GatewayMcpConnection,
  GatewayResourceDirectory,
} from "./gatewaySchemas";

// Cached workspace reads for the Apps, Accounts, and Connections tabs. Each gateway request is one
// atom, so tabs that send the same request share it, and a tab shown again renders its last result
// at once while it revalidates.

const IDLE_TTL = 5 * 60_000;
/** A tab shown again with data older than this asks the gateway again. */
const REVALIDATE_AFTER = 60_000;

const refreshSignalAtom = Atom.family((workspacePublicId: string) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`gateway-refresh:${workspacePublicId}`)),
);

function requestAtom<A>(
  workspacePublicId: string,
  label: string,
  request: (signal: AbortSignal) => Promise<GatewayResult<A>>,
) {
  return Atom.make((get) => {
    get(refreshSignalAtom(workspacePublicId));
    return Effect.promise(request);
  }).pipe(Atom.setIdleTTL(IDLE_TTL), Atom.withLabel(`gateway:${label}`));
}

/** Families key on strings; a pair goes in as JSON. */
function pairKey(first: string, second: string): string {
  return JSON.stringify([first, second]);
}

export function refreshGatewayConnectedClients(workspacePublicId: string): void {
  const atom = clientsRefreshSignalAtom(workspacePublicId);
  appAtomRegistry.set(atom, appAtomRegistry.get(atom) + 1);
}

const clientsRefreshSignalAtom = Atom.family((workspacePublicId: string) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`gateway-clients-refresh:${workspacePublicId}`)),
);

// Derived atoms wait for refreshed parents, so they show `waiting` over their last value.
const WAIT = { suspendOnWaiting: true } as const;

/** Signals the Accounts and Apps tabs treat as fatal; other failures of optional reads degrade. */
function isFatalOptionalError(error: GatewayError): boolean {
  return error.kind === "unauthenticated" || error.kind === "drift";
}

interface GatewayDirectory {
  readonly resources: GatewayResourceDirectory;
  readonly catalog: readonly GatewayCatalogEntry[];
}

interface GatewayAccountsData extends GatewayDirectory {
  readonly detailsById: ReadonlyMap<string, GatewayAccountDetail>;
}

interface GatewayConnectionsData {
  readonly connections: readonly GatewayMcpConnection[];
  readonly resources: GatewayResourceDirectory;
  /** For app icons; empty when the catalog could not be read. */
  readonly catalog: readonly GatewayCatalogEntry[];
}

/**
 * Available and managed resources merged, so Owners and Admins also see apps they manage but
 * cannot use. Members cannot read the managed view; they get the available one.
 */
export function combineDirectory(
  available: GatewayResult<GatewayResourceDirectory>,
  managed: GatewayResult<GatewayResourceDirectory>,
  catalog: GatewayResult<readonly GatewayCatalogEntry[]>,
): GatewayResult<GatewayDirectory> {
  if (!available.ok) return available;
  if (!managed.ok && isFatalOptionalError(managed.error)) return managed;
  if (!catalog.ok && isFatalOptionalError(catalog.error)) return catalog;
  return {
    ok: true,
    data: displayDirectory(
      managed.ok ? mergeResourceDirectories(available.data, managed.data) : available.data,
      catalog.ok ? catalog.data : [],
    ),
  };
}

/** `details` follows the directory's account order; an account whose details fail is left out. */
export function combineAccounts(
  directory: GatewayDirectory,
  details: readonly GatewayResult<GatewayAccountDetail>[],
): GatewayResult<GatewayAccountsData> {
  const detailsById = new Map<string, GatewayAccountDetail>();
  directory.resources.accounts.forEach((entry, index) => {
    const detail = details[index];
    if (detail?.ok) detailsById.set(entry.account.id, detail.data);
  });
  return { ok: true, data: { ...directory, detailsById } };
}

export function combineConnections(
  connections: GatewayResult<readonly GatewayMcpConnection[]>,
  resources: GatewayResult<GatewayResourceDirectory>,
  catalog: GatewayResult<readonly GatewayCatalogEntry[]>,
): GatewayResult<GatewayConnectionsData> {
  if (!connections.ok) return connections;
  if (!resources.ok) return resources;
  if (!catalog.ok && isFatalOptionalError(catalog.error)) return catalog;
  return {
    ok: true,
    data: {
      connections: connections.data,
      ...displayDirectory(resources.data, catalog.ok ? catalog.data : []),
    },
  };
}

// Each session gets independent atom families, including their in-flight and derived reads.
export const queriesForSession = Atom.family((_sessionId: string) => {
  const resourcesAtom = Atom.family((key: string) => {
    const [workspacePublicId, view] = JSON.parse(key) as [string, "available" | "managed"];
    return requestAtom(workspacePublicId, `resources:${key}`, (signal) =>
      gatewayClient.listResources(workspacePublicId, { view, signal }),
    );
  });

  const catalogAtom = Atom.family((workspacePublicId: string) =>
    requestAtom(workspacePublicId, `catalog:${workspacePublicId}`, (signal) =>
      gatewayClient.listCatalog(workspacePublicId, undefined, { signal }),
    ),
  );

  const mcpConnectionsAtom = Atom.family((workspacePublicId: string) =>
    requestAtom(workspacePublicId, `mcp-connections:${workspacePublicId}`, (signal) =>
      gatewayClient.listMcpConnections(workspacePublicId, { signal }),
    ),
  );

  /**
   * The member's own client grants, with the gateway origin. Also refreshed on its own, since an
   * environment's OAuth sign-in adds a grant without any change in Fide.
   */
  const gatewayConnectedClientsAtom = Atom.family((workspacePublicId: string) =>
    Atom.make((get) => {
      get(refreshSignalAtom(workspacePublicId));
      get(clientsRefreshSignalAtom(workspacePublicId));
      return Effect.promise((signal): Promise<GatewayResult<GatewayConnectedClients>> =>
        gatewayClient.listConnectedClients(workspacePublicId, { signal }),
      );
    }).pipe(Atom.setIdleTTL(IDLE_TTL), Atom.withLabel(`gateway:mcp-agents:${workspacePublicId}`)),
  );

  /** Groups and their member directory; regular members see only their own groups. */
  const gatewayGroupsAtom = Atom.family((workspacePublicId: string) =>
    requestAtom(workspacePublicId, `groups:${workspacePublicId}`, (signal) =>
      gatewayClient.listGroups(workspacePublicId, { signal }),
    ),
  );

  const accountDetailAtom = Atom.family((key: string) => {
    const [workspacePublicId, accountId] = JSON.parse(key) as [string, string];
    return requestAtom(workspacePublicId, `account:${key}`, (signal) =>
      gatewayClient.getAccount(workspacePublicId, accountId, { signal }),
    );
  });

  /** The workspace's resources and catalog, as `combineDirectory` reads them. */
  const gatewayDirectoryAtom = Atom.family((workspacePublicId: string) =>
    Atom.make((get) =>
      Effect.gen(function* () {
        const [available, managed, catalog] = yield* Effect.all(
          [
            get.result(resourcesAtom(pairKey(workspacePublicId, "available")), WAIT),
            get.result(resourcesAtom(pairKey(workspacePublicId, "managed")), WAIT),
            get.result(catalogAtom(workspacePublicId), WAIT),
          ],
          { concurrency: "unbounded" },
        );
        return combineDirectory(available, managed, catalog);
      }),
    ).pipe(Atom.setIdleTTL(IDLE_TTL), Atom.withLabel(`gateway-directory:${workspacePublicId}`)),
  );

  /** The directory plus each account's details. */
  const gatewayAccountsAtom = Atom.family((workspacePublicId: string) =>
    Atom.make((get) =>
      Effect.gen(function* () {
        const directory = yield* get.result(gatewayDirectoryAtom(workspacePublicId), WAIT);
        if (!directory.ok) return directory;
        const details = yield* Effect.forEach(
          directory.data.resources.accounts,
          (entry) =>
            get.result(accountDetailAtom(pairKey(workspacePublicId, entry.account.id)), WAIT),
          { concurrency: "unbounded" },
        );
        return combineAccounts(directory.data, details);
      }),
    ).pipe(Atom.setIdleTTL(IDLE_TTL), Atom.withLabel(`gateway-accounts:${workspacePublicId}`)),
  );

  /** The member's own MCP connections, the resources they can use, and the catalog for icons. */
  const gatewayConnectionsAtom = Atom.family((workspacePublicId: string) =>
    Atom.make((get) =>
      Effect.gen(function* () {
        const [connections, resources, catalog] = yield* Effect.all(
          [
            get.result(mcpConnectionsAtom(workspacePublicId), WAIT),
            get.result(resourcesAtom(pairKey(workspacePublicId, "available")), WAIT),
            get.result(catalogAtom(workspacePublicId), WAIT),
          ],
          { concurrency: "unbounded" },
        );
        return combineConnections(connections, resources, catalog);
      }),
    ).pipe(Atom.setIdleTTL(IDLE_TTL), Atom.withLabel(`gateway-connections:${workspacePublicId}`)),
  );

  return Atom.make({
    mcpConnectionsAtom,
    gatewayConnectedClientsAtom,
    gatewayGroupsAtom,
    gatewayDirectoryAtom,
    gatewayAccountsAtom,
    gatewayConnectionsAtom,
  }).pipe(Atom.setIdleTTL(IDLE_TTL));
});
export function useGatewayAtoms() {
  const { session } = useFide();
  return useAtomValue(queriesForSession(session.id ?? "signed-out"));
}

/**
 * Asks the gateway again for everything cached for the workspace. Tabs refresh this way after any
 * change, since one change can show up in several tabs (an installed app adds account
 * requirements and connection targets).
 */
export function refreshGatewayWorkspace(workspacePublicId: string): void {
  const atom = refreshSignalAtom(workspacePublicId);
  appAtomRegistry.set(atom, appAtomRegistry.get(atom) + 1);
}

export interface GatewayQueryView<A> {
  /** The latest data; null before the first answer and while the latest answer is an error. */
  readonly data: A | null;
  readonly error: GatewayError | null;
  /** No answer yet. */
  readonly loading: boolean;
  /** Asking again while an answer is shown. */
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

/**
 * Reads a cached gateway query. Shown again with an error or data older than `REVALIDATE_AFTER`,
 * it asks the gateway again and keeps showing the cached answer meanwhile.
 */
export function useGatewayQuery<A>(
  workspacePublicId: string,
  atom: Atom.Atom<AsyncResult.AsyncResult<GatewayResult<A>, never>>,
): GatewayQueryView<A> {
  const result = useAtomValue(atom);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revalidates a cached gateway answer when a tab is shown again
  useEffect(() => {
    const current = appAtomRegistry.get(atom);
    if (current._tag !== "Success" || current.waiting) return;
    if (!current.value.ok || Date.now() - current.timestamp > REVALIDATE_AFTER) {
      refreshGatewayWorkspace(workspacePublicId);
    }
  }, [workspacePublicId, atom]);

  // Gateway requests answer failures as results; a failed atom is a bug, so let it surface.
  if (result._tag === "Failure") throw Cause.squash(result.cause);
  const answer = AsyncResult.isSuccess(result) ? result.value : null;
  return {
    data: answer?.ok ? answer.data : null,
    error: answer !== null && !answer.ok ? answer.error : null,
    loading: answer === null,
    refreshing: answer !== null && result.waiting,
    refresh: () => refreshGatewayWorkspace(workspacePublicId),
  };
}
