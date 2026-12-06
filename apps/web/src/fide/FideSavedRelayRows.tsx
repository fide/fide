import { useAtomValue } from "@effect/atom-react";
import { hasRelayRoute } from "@t3tools/client-runtime/connection";
import { Discovery } from "@t3tools/client-runtime/relay";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { requestConfirmDialog } from "~/confirmDialog";
import { useRelayEnvironmentDiscovery, useRetainedRelayEnvironments } from "~/state/environments";
import { workspaceConnections } from "./cloudConnectionState";
import { useFideCloudSandboxEnvironmentIds } from "./FideCloudConnectionScope";
import { FideDiscoveredRelayMenu, FideRelayAccessBadge } from "./FideConnectControls";
import { FideSandboxCard } from "./FideSandboxCard";
import { savedRelayState } from "./savedRelayState";
import { useWorkspaceConnections } from "./FideWorkspaceConnectionSync";
import type { SavedWorkspaceConnection } from "./workspaceConnections";
import { upstreamEnvironmentCatalog } from "./workspaceConnectionCatalog";

/**
 * Saved environments of the active workspace that have no relay route on this device: hidden ones,
 * and ones that could not be added. Each can be removed from the workspace here, since the
 * environment rows only list what this device has registered.
 */
export function FideSavedRelayRows() {
  const connections = useWorkspaceConnections();
  const catalog = useAtomValue(upstreamEnvironmentCatalog.catalogValueAtom);
  const discovery = useRelayEnvironmentDiscovery();
  const sandboxEnvironmentIds = useFideCloudSandboxEnvironmentIds();
  if (connections === null || !catalog.isReady) return null;
  const rows = connections.saved.filter((row) => {
    if (row.kind !== "relay" || sandboxEnvironmentIds.includes(row.id)) return false;
    const entry = catalog.entries.get(EnvironmentId.make(row.id));
    return entry === undefined || !hasRelayRoute(entry);
  });
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map((row) => (
        <SavedRelayRow
          key={row.id}
          row={row}
          hidden={connections.hidden.has(`relay:${row.id}`)}
          discovery={discovery}
        />
      ))}
    </>
  );
}

function SavedRelayRow({
  row,
  hidden,
  discovery,
}: {
  readonly row: SavedWorkspaceConnection;
  readonly hidden: boolean;
  readonly discovery: Discovery.RelayEnvironmentDiscoveryState;
}) {
  const retained = useRetainedRelayEnvironments();
  const discoveredEnvironment = retained.get(EnvironmentId.make(row.id))?.environment;
  const state = savedRelayState({
    hidden,
    registration: Discovery.relayEnvironmentRegistration(discovery, row.id),
    availability: discovery.environments.get(row.id)?.availability,
    discoveryFailed: Option.isSome(discovery.error),
  });

  // The row leaves the list as soon as the removal starts, so a failure is reported as a toast.
  const removeFromDevices = async () => {
    const confirmed = await requestConfirmDialog(
      `Remove ${row.label} from all your devices?\nThis clears the saved connection across your browsers in this workspace. It does not unlink ${row.label} from Fide Connect.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    workspaceConnections.inBackground(
      `Could not remove ${row.label}`,
      workspaceConnections.remove("relay", row.id),
    );
  };

  return (
    <FideSandboxCard
      title={<h3 className="truncate text-sm font-medium text-foreground">{row.label}</h3>}
      badges={
        <>
          <Badge size="sm" variant="outline">
            {state.badge}
          </Badge>
          <FideRelayAccessBadge accessMode={discoveredEnvironment?.accessMode} />
        </>
      }
      subtitle={state.detail}
      actions={
        <>
          {hidden ? (
            <Button size="sm" onClick={() => workspaceConnections.show("relay", row.id)}>
              Show on this device
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => void removeFromDevices()}>
            Remove from all your devices
          </Button>
          {discoveredEnvironment ? (
            <FideDiscoveredRelayMenu environment={discoveredEnvironment} />
          ) : null}
        </>
      }
    />
  );
}
