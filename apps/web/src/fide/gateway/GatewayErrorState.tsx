import { useGT, T } from "gt-react";
import { RefreshCwIcon } from "lucide-react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";

import type { GatewayError } from "./gatewayClient";

export function GatewayErrorState({
  title,
  error,
  onRetry,
  unauthenticatedNoun = "workspace tools",
}: {
  readonly title: string;
  readonly error: GatewayError;
  readonly onRetry: () => void;
  readonly unauthenticatedNoun?: string;
}) {
  const gt = useGT();
  if (error.kind === "unauthenticated") {
    return (
      <>
        <SettingsSection title={title}>
          <SettingsRow
            title={gt`Session expired`}
            description={gt`Your Fide session expired. Sign in again to manage ${{ unauthenticatedNoun }}.`}
            control={
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={onRetry}>
                  <RefreshCwIcon className="size-3.5" aria-hidden />
                  <T>Retry</T>
                </Button>
              </div>
            }
          />
        </SettingsSection>
      </>
    );
  }

  if (error.kind === "unavailable") {
    return (
      <SettingsSection title={title}>
        <SettingsRow
          title={gt`Workspace tools unavailable`}
          description={error.message}
          control={
            <Button size="sm" variant="outline" onClick={onRetry}>
              <RefreshCwIcon className="size-3.5" aria-hidden />
              <T>Retry</T>
            </Button>
          }
        />
      </SettingsSection>
    );
  }

  const heading =
    error.kind === "drift"
      ? "Gateway response mismatch"
      : error.kind === "forbidden"
        ? "Permission denied"
        : "Could not load workspace tools";

  return (
    <SettingsSection title={title}>
      <SettingsRow
        title={heading}
        description={error.message}
        control={
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RefreshCwIcon className="size-3.5" aria-hidden />
            <T>Retry</T>
          </Button>
        }
      />
    </SettingsSection>
  );
}
