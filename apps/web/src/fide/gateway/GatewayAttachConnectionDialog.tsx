import type { EnvironmentId, McpServerConfig } from "@t3tools/contracts";
import { useFideSession } from "@fide-work/auth/react";
import { useConvexAuth } from "convex/react";
import { Link2Icon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { isElectron } from "~/env";
import { useRetainedRelayEnvironments } from "~/state/environments";
import { useFideCloudSandbox } from "../FideCloudConnectionScope";
import { fideCloudAuth } from "../FideCloudProvider";
import { useFideActiveWorkspace } from "../useFideActiveWorkspace";
import {
  buildWorkspaceConnectionMcpConfig,
  deriveWorkspaceConnectionServerName,
  partitionConnectionsForEnvironment,
} from "./gatewayAttach.logic";
import { type GatewayError, gatewayClient } from "./gatewayClient";
import { formatToolModeLabel, summarizeConnectionApps } from "./gatewayConnections.logic";
import type { GatewayMcpConnection, GatewayResourceApp } from "./gatewaySchemas";

function isDesktopAppRuntime(): boolean {
  return isElectron || (typeof window !== "undefined" && window.location.protocol === "fide:");
}

function useIsSharedEnvironment(environmentId: EnvironmentId): boolean {
  const sandbox = useFideCloudSandbox(environmentId);
  const retained = useRetainedRelayEnvironments();
  return (
    sandbox?.accessMode === "shared" ||
    retained.get(environmentId)?.environment.accessMode === "shared"
  );
}

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly error: GatewayError }
  | {
      readonly kind: "loaded";
      readonly connections: readonly GatewayMcpConnection[];
      readonly resourceApps: readonly GatewayResourceApp[];
    };

function GatewayAttachConnectionBody({
  workspacePublicId,
  environmentId,
  environmentLabel,
  existingUrls,
  takenNames,
  onAttach,
  onClose,
  onOpenConnectionsTab,
  onRetry,
}: {
  readonly workspacePublicId: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly existingUrls: ReadonlySet<string>;
  readonly takenNames: ReadonlySet<string>;
  readonly onAttach: (server: { name: string; config: McpServerConfig }) => Promise<void>;
  readonly onClose: () => void;
  readonly onOpenConnectionsTab: () => void;
  readonly onRetry: () => void;
}) {
  const isShared = useIsSharedEnvironment(environmentId);
  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [attachingId, setAttachingId] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch workspace connections and resources with abort cleanup on mount
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const [connectionsRes, resourcesRes] = await Promise.all([
        gatewayClient.listMcpConnections(workspacePublicId, { signal: controller.signal }),
        gatewayClient.listResources(workspacePublicId, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      if (!connectionsRes.ok) {
        setLoadState({ kind: "error", error: connectionsRes.error });
        return;
      }
      if (!resourcesRes.ok) {
        setLoadState({ kind: "error", error: resourcesRes.error });
        return;
      }
      setLoadState({
        kind: "loaded",
        connections: connectionsRes.data,
        resourceApps: resourcesRes.data.apps,
      });
    })();
    return () => {
      controller.abort();
    };
  }, [workspacePublicId]);

  const handleSelect = async (connection: GatewayMcpConnection) => {
    if (attachingId !== null) return;
    setAttachingId(connection.id);
    try {
      const name = deriveWorkspaceConnectionServerName(connection, takenNames);
      const config = buildWorkspaceConnectionMcpConfig(connection.url);
      await onAttach({ name, config });
      onClose();
    } finally {
      setAttachingId(null);
    }
  };

  const sharedBanner = isShared ? (
    <div className="mb-3 flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
      <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        <strong>{environmentLabel}</strong> is a Shared environment. Only connections whose apps are
        shared with <strong>Everyone</strong> and use shared or credential-free accounts are offered
        here.
      </span>
    </div>
  ) : null;

  if (loadState.kind === "loading") {
    return (
      <>
        {sharedBanner}
        <p className="py-4 text-sm text-muted-foreground">Loading workspace connections…</p>
      </>
    );
  }

  if (loadState.kind === "error") {
    return (
      <>
        {sharedBanner}
        <div className="space-y-2 py-2">
          <p role="alert" className="text-sm text-destructive">
            {loadState.error.kind === "unauthenticated"
              ? "Your Fide session expired. Sign in again to load workspace connections."
              : loadState.error.message}
          </p>
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RefreshCwIcon className="size-3.5" aria-hidden />
            Retry
          </Button>
        </div>
      </>
    );
  }

  const { connections, resourceApps } = loadState;
  const { eligible, excluded } = partitionConnectionsForEnvironment(
    connections,
    resourceApps,
    isShared,
  );
  const resourceAppsById = new Map(resourceApps.map((entry) => [entry.app.id, entry]));

  if (connections.length === 0) {
    return (
      <>
        {sharedBanner}
        <div className="space-y-3 py-2">
          <p className="text-sm text-muted-foreground">
            You don&apos;t have any workspace connections yet. Create one in the Connections tab
            first, then attach it here.
          </p>
          <Button
            size="sm"
            onClick={() => {
              onClose();
              onOpenConnectionsTab();
            }}
          >
            Open Connections tab
          </Button>
        </div>
      </>
    );
  }

  if (eligible.length === 0) {
    return (
      <>
        {sharedBanner}
        <div className="space-y-3 py-2">
          <p className="text-sm text-muted-foreground">
            None of your {connections.length}{" "}
            {connections.length === 1 ? "connection is" : "connections are"} eligible for a Shared
            environment. Create a connection using only Everyone apps with shared or credential-free
            accounts.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              onClose();
              onOpenConnectionsTab();
            }}
          >
            Manage Connections
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      {sharedBanner}
      <div className="space-y-2">
        {eligible.map((connection) => {
          const alreadyAdded = existingUrls.has(connection.url);
          const busy = attachingId === connection.id;
          return (
            <div
              key={connection.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{connection.name}</span>
                  <Badge size="sm" variant="outline">
                    {formatToolModeLabel(connection.toolMode)}
                  </Badge>
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {summarizeConnectionApps(connection, resourceAppsById)}
                </p>
              </div>
              <Button
                size="sm"
                variant={alreadyAdded ? "outline" : "default"}
                disabled={alreadyAdded || attachingId !== null}
                onClick={() => void handleSelect(connection)}
              >
                {alreadyAdded ? "Added" : busy ? "Adding…" : "Add"}
              </Button>
            </div>
          );
        })}
        {excluded.length > 0 ? (
          <p className="pt-1 text-xs text-muted-foreground">
            {excluded.length}{" "}
            {excluded.length === 1
              ? "other connection is hidden"
              : "other connections are hidden"}{" "}
            because it uses a private, group-scoped, or personal-account app.
          </p>
        ) : null}
      </div>
    </>
  );
}

interface AddWorkspaceConnectionActionProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly disabledReason?: string | undefined;
  readonly existingUrls: ReadonlySet<string>;
  readonly takenNames: ReadonlySet<string>;
  readonly onAttach: (server: { name: string; config: McpServerConfig }) => Promise<void>;
  readonly onOpenConnectionsTab: () => void;
}

function AddWorkspaceConnectionActionInner({
  environmentId,
  environmentLabel,
  disabledReason,
  existingUrls,
  takenNames,
  onAttach,
  onOpenConnectionsTab,
}: AddWorkspaceConnectionActionProps) {
  const session = useFideSession();
  const convex = useConvexAuth();
  const { workspace } = useFideActiveWorkspace();
  const [open, setOpen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  if (
    session.isPending ||
    !session.data ||
    convex.isLoading ||
    !convex.isAuthenticated ||
    !workspace
  ) {
    return null;
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabledReason !== undefined}
        title={disabledReason}
        onClick={() => setOpen(true)}
      >
        <Link2Icon className="size-3.5" aria-hidden />
        Workspace connection
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add workspace connection</DialogTitle>
            <DialogDescription>
              Attach a scoped MCP connection from {workspace.name} to {environmentLabel}. You will
              sign in once via OAuth on this environment.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {open ? (
              <GatewayAttachConnectionBody
                key={`${workspace.publicId}:${reloadNonce}`}
                workspacePublicId={workspace.publicId}
                environmentId={environmentId}
                environmentLabel={environmentLabel}
                existingUrls={existingUrls}
                takenNames={takenNames}
                onAttach={onAttach}
                onClose={() => setOpen(false)}
                onOpenConnectionsTab={onOpenConnectionsTab}
                onRetry={() => setReloadNonce((n) => n + 1)}
              />
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" />}>Close</DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

/**
 * Renders the "Add workspace connection" button next to "Add server" in Settings → Tools → MCP servers.
 * Hidden cleanly for local-only, signed-out, or desktop (`fide://app`) users.
 */
export function AddWorkspaceConnectionAction(props: AddWorkspaceConnectionActionProps) {
  if (!fideCloudAuth || isDesktopAppRuntime()) return null;
  return <AddWorkspaceConnectionActionInner {...props} />;
}
