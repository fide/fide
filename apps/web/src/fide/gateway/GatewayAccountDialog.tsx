import { toastManager } from "~/components/ui/toast";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { displayAccountLabel, formatAccountSubtitle } from "./gatewayAccounts.logic";
import { useState } from "react";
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
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { AppRead } from "./app/AppRead";
import { formatGatewayErrorSummary } from "./gatewayApps.logic";
import { gatewayClient } from "./gatewayClient";
import type { GatewayProviderAuthMethod, GatewayAccountDetail } from "./gatewaySchemas";

function formatAuthMethodKind(
  methodName: string | undefined,
  authMap: Readonly<Record<string, GatewayProviderAuthMethod>> | undefined,
): string | null {
  if (!methodName) return null;
  const auth = authMap?.[methodName];
  if (auth?.type === "oauth2") return "OAuth";
  if (auth?.type === "secrets") return auth.label || "API key";
  return methodName;
}

type Props = {
  workspace: string;
  accountId: string;
  detail?: GatewayAccountDetail | undefined;
  onClose: () => void;
  onSaved: () => void;
  reconnect?: (() => void) | undefined;
};

export function GatewayAccountDialog({
  workspace,
  accountId,
  detail,
  onClose,
  onSaved,
  reconnect,
}: Props) {
  const [saving, setSaving] = useState(false);
  const form = (data: GatewayAccountDetail) => (
    <AccountForm
      detail={data}
      disconnect={async () => {
        setSaving(true);
        const result = await gatewayClient.disconnectAccount(workspace, accountId);
        setSaving(false);
        if (!result.ok) return formatGatewayErrorSummary(result.error);
        toastManager.add({ type: "success", title: "Account disconnected" });
        onClose();
        onSaved();
        return null;
      }}
      workspace={workspace}
      refresh={onSaved}
      reconnect={reconnect}
      saving={saving}
      save={async (changes) => {
        setSaving(true);
        const result = await gatewayClient.updateAccount(workspace, accountId, changes);
        setSaving(false);
        if (!result.ok) return formatGatewayErrorSummary(result.error);
        onClose();
        onSaved();
        return null;
      }}
    />
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-lg" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>Account details</DialogTitle>
          <DialogDescription>
            These details apply everywhere this account is linked.
          </DialogDescription>
        </DialogHeader>
        {detail ? (
          form(detail)
        ) : (
          <AppRead load={(signal) => gatewayClient.getAccount(workspace, accountId, { signal })}>
            {form}
          </AppRead>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function AccountForm({
  disconnect,
  reconnect,
  workspace,
  refresh,
  detail,
  saving,
  save,
}: {
  workspace: string;
  refresh: () => void;
  reconnect?: (() => void) | undefined;
  detail: GatewayAccountDetail;
  saving: boolean;
  disconnect: () => Promise<string | null>;
  save: (changes: { label?: string; description?: string | null }) => Promise<string | null>;
}) {
  const { account, canManage } = detail;
  const originalLabel = displayAccountLabel(account.label);
  const [name, setName] = useState(originalLabel);
  const [confirming, setConfirming] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const identity = formatAccountSubtitle(detail.health);
  const email = detail.health.info?.email;
  const method = formatAuthMethodKind(account.method, detail.provider.definition.auth);
  const provider = detail.provider.definition.name;
  const providerName =
    provider === "Executor" && account.label === "Your Executor access" ? "Fide" : provider;

  const [description, setDescription] = useState(account.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const label = name.trim();
  const nextDescription = description.trim() || null;
  const changes = {
    ...(label !== originalLabel ? { label } : {}),
    ...(nextDescription !== account.description ? { description: nextDescription } : {}),
  };
  const ready = canManage && !saving && label.length > 0 && Object.keys(changes).length > 0;
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!ready) return;
        setError(null);
        const message = await save(changes);
        if (message) setError(message);
      }}
    >
      <DialogPanel>
        <div className="space-y-4">
          <label className="flex flex-col gap-2 text-sm font-medium">
            Account name
            <Input
              required
              maxLength={120}
              value={name}
              readOnly={!canManage}
              disabled={saving}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-2 text-sm font-medium">
            Description for agents
            <Textarea
              rows={4}
              maxLength={500}
              value={description}
              readOnly={!canManage}
              disabled={saving}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                canManage
                  ? "For example, use this account for support tickets in the production workspace."
                  : undefined
              }
            />
            <span className="text-xs font-normal text-muted-foreground">
              Optional. Agents use this description and the account name to choose between accounts.
              Leave out passwords and API keys.
            </span>
          </label>
          <section className="space-y-2 text-sm">
            <h3 className="font-medium">Sign-in details</h3>
            <p className="break-words text-muted-foreground">
              {[
                providerName,
                method === "Executor API key" ? "Fide API key" : method,
                identity,
                email !== identity ? email : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                {reconnect && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={saving || Object.keys(changes).length > 0}
                    onClick={reconnect}
                  >
                    Reconnect
                  </Button>
                )}
                <Button
                  type="button"
                  variant="destructive-outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => setConfirming(true)}
                >
                  Disconnect
                </Button>
              </div>
            )}
          </section>
          <AccountHealth workspace={workspace} detail={detail} refresh={refresh} />
          {!canManage && (
            <p className="text-sm text-muted-foreground">
              You can view this account but don’t have permission to edit it.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
          {canManage ? "Cancel" : "Close"}
        </DialogClose>
        {canManage && (
          <Button type="submit" disabled={!ready}>
            {saving && !confirming ? "Saving…" : "Save changes"}
          </Button>
        )}
      </DialogFooter>
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !saving) {
            setConfirming(false);
            setDisconnectError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {originalLabel || providerName}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the saved {providerName} credentials from this workspace. Apps or
              workspace servers using this account will stop working until another account is
              linked.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {disconnectError ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {disconnectError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={saving} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={saving}
              type="button"
              onClick={async () => {
                setDisconnectError(null);
                setDisconnectError(await disconnect());
              }}
            >
              {saving ? "Disconnecting…" : "Disconnect"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </form>
  );
}

// Adapted from Executor’s account-health view. See app/LICENSE.
function AccountHealth({
  workspace,
  detail,
  refresh,
}: {
  workspace: string;
  detail: GatewayAccountDetail;
  refresh: () => void;
}) {
  const [health, setHealth] = useState(detail.health);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <section className="space-y-2 text-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">Account health</h3>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            setError(undefined);
            const result = await gatewayClient.checkAccount(workspace, detail.account.id);
            setChecking(false);
            if (!result.ok) return setError(formatGatewayErrorSummary(result.error));
            setHealth(result.data);
            refresh();
          }}
        >
          {checking ? "Checking…" : "Check health"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {health.apps.length === 0 && (
        <p className="text-muted-foreground">No app checks available.</p>
      )}
      {health.apps.map(({ app, checkable, check }) => (
        <div key={app} className="border-t pt-2">
          <div className="flex justify-between gap-2">
            <span>{detail.apps.find((a) => a.id === app)?.name ?? app}</span>
            <span>
              {!checkable
                ? "No check available"
                : !check
                  ? "Not checked"
                  : check.status.replaceAll("_", " ")}
              {check && !check.current ? " · outdated" : ""}
            </span>
          </div>
          {check && (
            <p className="text-xs text-muted-foreground">
              {new Date(check.checkedAt).toLocaleString()} {check.message}
            </p>
          )}
        </div>
      ))}
    </section>
  );
}
