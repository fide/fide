import { useState } from "react";
import { ensureLocalApi } from "~/localApi";
import { toastManager } from "~/components/ui/toast";
import { Button } from "~/components/ui/button";
import { formatGatewayErrorSummary } from "../gatewayApps.logic";
import type { GatewayResult } from "../gatewayClient";

export function AppAction<T>({
  label,
  confirm,
  disabled,
  onBusyChange,
  request,
  done,
}: {
  label: string;
  confirm?: string;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  request: () => Promise<GatewayResult<T>>;
  done: (value: T) => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || busy}
        onClick={async () => {
          setBusy(true);
          onBusyChange?.(true);
          setError(undefined);
          try {
            if (
              confirm &&
              !(await ensureLocalApi().dialogs.confirm(confirm, { initialFocus: "cancel" }))
            )
              return;
            const response = await request();
            if (!response.ok) {
              setError(formatGatewayErrorSummary(response.error));
              return;
            }
            await done(response.data);
          } catch (cause) {
            setError(
              cause instanceof Error
                ? cause.message
                : "Could not confirm this action. Check its status before retrying.",
            );
          } finally {
            setBusy(false);
            onBusyChange?.(false);
          }
        }}
      >
        {busy ? "Working…" : label}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function useAppRefresh() {
  const [revision, setRevision] = useState(0);
  return {
    revision,
    refresh: () => setRevision((n) => n + 1),
    saved: (title: string) => {
      toastManager.add({ title, type: "success" });
      setRevision((n) => n + 1);
    },
  };
}
