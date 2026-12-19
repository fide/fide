import { PlugIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { RelativeTime } from "~/components/RelativeTime";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { gatewayClient, type GatewayConnectedClients as ClientsData } from "./gatewayClient";
import { describeClientAccess, labelConnectedClients } from "./gatewayClients.logic";
import { refreshGatewayConnectedClients, type GatewayQueryView } from "./gatewayQueries";
import type { GatewayConnectedClient } from "./gatewaySchemas";

interface RevokeTarget {
  readonly grant: GatewayConnectedClient;
  readonly label: string;
}

/**
 * Each MCP client sign-in (one OAuth grant) in this workspace, revocable on its own. Revoking a
 * client leaves its connection working for every other client.
 */
export function GatewayConnectedClients({
  workspacePublicId,
  query,
  onRevoked,
}: {
  readonly workspacePublicId: string;
  readonly query: GatewayQueryView<ClientsData>;
  readonly onRevoked: () => void;
}) {
  const [revokeTarget, setRevokeTarget] = useState<RevokeTarget | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const revokeControllerRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an environment's MCP sign-in finishes in another window or tab, so returning here asks the gateway for new grants
  useEffect(() => {
    const refresh = () => refreshGatewayConnectedClients(workspacePublicId);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      revokeControllerRef.current?.abort();
    };
  }, [workspacePublicId]);

  const handleConfirmRevoke = async () => {
    if (revokeTarget === null || revoking) return;
    const controller = new AbortController();
    revokeControllerRef.current = controller;
    setRevoking(true);
    setRevokeError(null);
    const result = await gatewayClient.revokeConnectedClient(
      workspacePublicId,
      revokeTarget.grant.id,
      { signal: controller.signal },
    );
    // A workspace switch unmounts this view; its answer belongs to the old workspace.
    if (controller.signal.aborted) return;
    setRevoking(false);
    if (!result.ok) {
      setRevokeError(result.error.message);
      return;
    }
    setRevokeTarget(null);
    onRevoked();
  };

  const body = (() => {
    if (query.error !== null) {
      return (
        <SettingsRow
          title="Could not load connected clients"
          description={query.error.message}
          control={
            <Button size="sm" variant="outline" onClick={query.refresh}>
              Retry
            </Button>
          }
        />
      );
    }
    if (query.data === null) return <SettingsRow title="Loading connected clients…" />;
    const { clients } = query.data;
    if (clients.length === 0) {
      return (
        <SettingsRow title="No clients connected. Environments and MCP clients that sign in with a connection's URL appear here." />
      );
    }
    const labels = labelConnectedClients(clients);
    return clients.map((client) => {
      const label = labels.get(client.id) ?? client.id;
      return (
        <SettingsRow
          key={client.id}
          title={
            <span className="inline-flex min-w-0 items-center gap-2">
              <PlugIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{label}</span>
            </span>
          }
          description={
            <>
              {describeClientAccess(client.access)}
              {" · "}
              {client.lastActiveAt === null ? (
                "Not used yet"
              ) : (
                <>
                  Last used <RelativeTime timestamp={client.lastActiveAt} />
                </>
              )}
              {" · Connected "}
              <RelativeTime timestamp={client.connectedAt} />
            </>
          }
          control={
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() => {
                setRevokeError(null);
                setRevokeTarget({ grant: client, label });
              }}
            >
              Revoke client
              <span className="sr-only"> {label}</span>
            </Button>
          }
        />
      );
    });
  })();

  return (
    <>
      <SettingsSection
        title="Connected clients"
        description="Each sign-in from an environment or MCP client. Revoke one without affecting the connection it uses."
      >
        {body}
      </SettingsSection>
      <AlertDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !revoking) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revokeTarget?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              {revokeTarget === null
                ? null
                : `${revokeTarget.label} (${describeClientAccess(revokeTarget.grant.access)})`}{" "}
              loses access on its next call and must sign in again to reconnect. The connection
              itself and its other clients keep working.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {revokeError ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {revokeError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={revoking} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
            >
              {revoking ? "Revoking…" : "Revoke client"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
