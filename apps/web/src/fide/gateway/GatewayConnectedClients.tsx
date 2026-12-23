import { ToolsLoading } from "../ToolsLoading";
import { GatewayTable, GatewayInfoRow } from "./GatewayTable";
import { PlugIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FideIcon } from "../FideManagementDialog";
import { T3Wordmark } from "~/components/T3Wordmark";
import { MCP_APPS } from "~/components/mcp/mcpApps";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { isLoadableIconSrc } from "./gatewayAppIcon.logic";
import { useEnvironments } from "~/state/environments";
import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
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
import { describeClientAccess, labelConnectedClients, signInsFor } from "./gatewayClients.logic";
import { refreshGatewayConnectedClients, type GatewayQueryView } from "./gatewayQueries";
import type { GatewayConnectedClient } from "./gatewaySchemas";

function ClientIcon({ client }: { client: GatewayConnectedClient }) {
  const [failed, setFailed] = useState(false);
  const name = client.name?.trim().toLowerCase();
  if (name === "t3 code") return <T3Wordmark aria-hidden className="w-4 shrink-0" />;
  if (name === "fide") return <FideIcon className="size-4 shrink-0" />;
  const logo =
    MCP_APPS.find((app) => app.name.toLowerCase() === name)?.logo ??
    (client.icon && isLoadableIconSrc(client.icon) ? client.icon : null);
  return logo && !failed ? (
    <img
      alt=""
      src={logo}
      referrerPolicy="no-referrer"
      className="size-4 shrink-0 rounded-sm object-contain"
      onError={() => setFailed(true)}
    />
  ) : (
    <PlugIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
  );
}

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
  target,
}: {
  readonly workspacePublicId: string;
  readonly query: GatewayQueryView<ClientsData>;
  readonly target: Parameters<typeof signInsFor>[1];
}) {
  const { environments } = useEnvironments();
  const [revokeTarget, setRevokeTarget] = useState<RevokeTarget | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const revokeControllerRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the outstanding revocation request when its sign-in list unmounts
  useEffect(() => () => revokeControllerRef.current?.abort(), []);
  const clients = signInsFor(query.data?.clients ?? [], target);
  if (target.kind === "other" && !clients.length && !query.error) return null;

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
    refreshGatewayConnectedClients(workspacePublicId);
  };

  const body = (() => {
    if (query.error !== null) {
      return (
        <SettingsRow
          title="Could not load authorizations"
          description={query.error.message}
          control={
            <Button size="sm" variant="outline" onClick={query.refresh}>
              Retry
            </Button>
          }
        />
      );
    }
    if (query.data === null) return <ToolsLoading label="Loading authorizations" />;

    if (clients.length === 0) {
      return <SettingsRow title="No applications authorized yet." />;
    }
    const labels = labelConnectedClients(
      clients,
      new Map(
        environments.map((env) => [
          env.environmentId,
          settingsScopeEnvironmentLabel(env, environments),
        ]),
      ),
    );
    return (
      <GatewayTable kind="clients">
        {clients.map((client) => {
          const label = labels.get(client.id) ?? client.id;
          return (
            <GatewayInfoRow
              key={client.id}
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <ClientIcon client={client} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                </span>
              }
              description={
                <Tooltip>
                  <TooltipTrigger render={<span tabIndex={0} />}>
                    {target.kind === "other" && `${describeClientAccess(client.access)} · `}
                    {client.lastActiveAt === null ? (
                      "Not used yet"
                    ) : (
                      <>
                        Last used <RelativeTime timestamp={client.lastActiveAt} />
                      </>
                    )}
                  </TooltipTrigger>
                  <TooltipPopup>
                    Authorized {new Date(client.connectedAt).toLocaleString()}
                  </TooltipPopup>
                </Tooltip>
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
                  Revoke
                  <span className="sr-only"> {label}</span>
                </Button>
              }
            />
          );
        })}
      </GatewayTable>
    );
  })();

  return (
    <>
      {target.kind !== "other" && (
        <p className="mb-4 text-sm text-muted-foreground">
          Removing the last project revokes linked authorizations on that environment. Revoke other
          sign-ins here.
        </p>
      )}
      <SettingsSection
        hideTitle={target.kind !== "other"}
        title={target.kind === "other" ? "Other authorizations" : "Authorized applications"}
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
            <AlertDialogTitle>Revoke access for {revokeTarget?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              {revokeTarget === null
                ? null
                : `${revokeTarget.label} (${describeClientAccess(revokeTarget.grant.access)})`}{" "}
              loses access on its next call. Other authorizations stay active.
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
              {revoking ? "Revoking…" : "Revoke"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
