import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type AuthGrantScope, type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import { togglePairingScopeSelection } from "~/components/settings/ConnectionsSettings.logic";
import { connectionAtomRuntime } from "~/connection/runtime";
import type { ServerClientSessionRecord } from "~/environments/primary";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentSessionState } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { FidePairingScopePicker, FidePairingScopePresets } from "./FidePairingScopePicker";
import { describeFailure } from "./plugins/pluginScope";
import {
  editableSessionScopes,
  sessionScopesChanged,
  ungrantableSessionScopes,
} from "./fideSessionScopes";

const updateClientSessionScopesCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-auth:update-client-session-scopes",
  tag: WS_METHODS.fideAuthUpdateClientSessionScopes,
});

const resolveText = (message: string) => message;

/** Stock T3 servers have no `fide.auth.updateClientSessionScopes`, so only Fide servers get the button. */
export function FideEditSessionScopesButton({
  environmentId,
  clientSession,
  canEdit,
}: {
  environmentId: EnvironmentId | null;
  clientSession: ServerClientSessionRecord;
  canEdit: boolean;
}) {
  const isFideServer = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.fideServer === true,
  );
  const [open, setOpen] = useState(false);
  if (environmentId === null || !isFideServer || clientSession.current) return null;

  return (
    <>
      <Button size="xs" variant="outline" disabled={!canEdit} onClick={() => setOpen(true)}>
        Edit
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-3xl">
          <EditSessionScopesForm
            environmentId={environmentId}
            clientSession={clientSession}
            onClose={() => setOpen(false)}
          />
        </DialogPopup>
      </Dialog>
    </>
  );
}

function EditSessionScopesForm({
  environmentId,
  clientSession,
  onClose,
}: {
  environmentId: EnvironmentId;
  clientSession: ServerClientSessionRecord;
  onClose: () => void;
}) {
  const sessionState = useEnvironmentSessionState(environmentId);
  const delegatableScopes = sessionState.data?.authenticated
    ? (sessionState.data.permissions ?? sessionState.data.scopes ?? [])
    : [];
  const runUpdate = useAtomCommand(updateClientSessionScopesCommand, {
    reportFailure: false,
    reportDefect: false,
  });
  const [initialScopes] = useState(() =>
    editableSessionScopes(clientSession.scopes, delegatableScopes),
  );
  const [pairingScopes, setPairingScopes] = useState<ReadonlyArray<AuthGrantScope>>(initialScopes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedScopes = pairingScopes.filter((scope) => delegatableScopes.includes(scope));
  const lostScopes = ungrantableSessionScopes(clientSession.scopes, delegatableScopes);
  const canSave =
    !saving && selectedScopes.length > 0 && sessionScopesChanged(initialScopes, selectedScopes);

  const selectScopes = (scopes: ReadonlyArray<AuthGrantScope>) => setPairingScopes(scopes);

  const toggleScope = (scope: AuthGrantScope, checked: boolean) => {
    setPairingScopes((current) => togglePairingScopeSelection(current, scope, checked));
  };

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    const outcome = await runUpdate({
      environmentId,
      input: { sessionId: clientSession.sessionId, scopes: selectedScopes },
    });
    setSaving(false);
    if (outcome._tag === "Success") {
      toastManager.add({ type: "success", title: "Permissions updated" });
      onClose();
    } else if (!isAtomCommandInterrupted(outcome)) {
      setError(describeFailure(squashAtomCommandFailure(outcome)));
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit permissions</DialogTitle>
        <DialogDescription>
          Changes apply right away. The client reconnects with its new permissions.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-medium text-foreground">Permissions</h3>
            <FidePairingScopePresets
              delegatableScopes={delegatableScopes}
              selectedScopes={selectedScopes}
              disabled={saving}
              onSelectScopes={selectScopes}
              resolveMessage={resolveText}
            />
          </div>
          <FidePairingScopePicker
            delegatableScopes={delegatableScopes}
            pairingScopes={pairingScopes}
            selectedScopes={selectedScopes}
            disabled={saving}
            onToggle={toggleScope}
            resolveMessage={resolveText}
          />
          {lostScopes.length > 0 ? (
            <p className="text-xs text-warning">
              This client has permissions your session cannot grant. Saving removes them.
            </p>
          ) : null}
          {selectedScopes.length === 0 ? (
            <p className="text-xs text-destructive">Select at least one permission.</p>
          ) : null}
          {error !== null ? <p className="text-xs text-destructive">{error}</p> : null}
        </section>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" disabled={saving} onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!canSave} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}
