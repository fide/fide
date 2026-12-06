import { Discovery } from "@t3tools/client-runtime/relay";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { useT3ConnectAccountPage } from "~/components/clerk/T3ConnectAccountPages";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button, InlineButton } from "~/components/ui/button";
import { useRelayEnvironmentDiscovery, useRetainedRelayEnvironments } from "~/state/environments";
import { canUnlinkRelayEnvironment } from "./fideRelayEnvironmentAccess";
import { useWorkspaceConnections } from "./FideWorkspaceConnectionSync";

/**
 * Confirms removing a Fide Connect environment. One saved in the active workspace leaves every
 * browser signed in to it, so the copy says so; upstream's dialog says "from this device".
 */
export function FideRemoveRelayEnvironmentDialog({
  environmentLabel,
  environmentId,
  onCancel,
  onConfirm,
}: {
  readonly environmentLabel: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const accountPage = useT3ConnectAccountPage();
  const discovery = useRelayEnvironmentDiscovery();
  const retained = useRetainedRelayEnvironments();
  const connections = useWorkspaceConnections();
  const registration = environmentId
    ? Discovery.relayEnvironmentRegistration(discovery, environmentId)
    : "unknown";
  const discoveredEnvironment = environmentId
    ? retained.get(environmentId)?.environment
    : undefined;
  const canUnlink =
    discoveredEnvironment === undefined || canUnlinkRelayEnvironment(discoveredEnvironment);
  const saved =
    environmentId !== null &&
    (connections?.saved.some((row) => row.kind === "relay" && row.id === environmentId) ?? false);
  // Keep the closing dialog's text while it animates out.
  const [shown, setShown] = useState({ label: environmentLabel, registration, saved, canUnlink });
  if (
    environmentLabel !== null &&
    (environmentLabel !== shown.label ||
      registration !== shown.registration ||
      saved !== shown.saved ||
      canUnlink !== shown.canUnlink)
  ) {
    setShown({ label: environmentLabel, registration, saved, canUnlink });
  }
  const openAccountPage = accountPage.open;
  const accountPageLink = openAccountPage ? (
    <InlineButton
      onClick={() => {
        onCancel();
        openAccountPage();
      }}
    >
      Fide Connect settings
    </InlineButton>
  ) : null;

  return (
    <>
      <AlertDialog
        open={environmentLabel !== null}
        onOpenChange={(open) => {
          if (!open) onCancel();
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {shown.saved
                ? `Remove ${shown.label} from all your devices?`
                : `Remove ${shown.label} from this device?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {shown.saved
                ? "It disconnects across all of your browsers in this workspace, without affecting other members. This device also forgets its pairing, credentials, and cached threads."
                : "This forgets its pairing, credentials, and cached threads here."}
            </AlertDialogDescription>
            <AlertDialogDescription>
              {shown.registration === "registered" ? (
                accountPageLink ? (
                  <>
                    It stays linked to Fide Connect, and you can connect it again later. Unlink it
                    in {accountPageLink} to free it.
                  </>
                ) : shown.canUnlink ? (
                  "It stays linked to Fide Connect, and you can connect it again later or unlink it from its menu."
                ) : (
                  "It stays linked to Fide Connect for this workspace. A workspace owner can unlink it."
                )
              ) : shown.registration === "unregistered" ? (
                "It's no longer linked to Fide Connect."
              ) : accountPageLink ? (
                <>This doesn't unlink it from Fide Connect. To unlink it, use {accountPageLink}.</>
              ) : (
                "This doesn't unlink it from Fide Connect. Use Unlink from Fide Connect in its menu to revoke access."
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" onClick={onConfirm}>
              {shown.saved ? "Remove from all your devices" : "Remove from this device"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {accountPage.portals}
    </>
  );
}
