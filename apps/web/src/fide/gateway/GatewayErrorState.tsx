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
  if (error.kind === "unauthenticated") {
    return (
      <>
        <SettingsSection title={title}>
          <SettingsRow
            title="Session expired"
            description={`Your Fide session expired. Sign in again to manage ${unauthenticatedNoun}.`}
            control={
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={onRetry}>
                  <RefreshCwIcon className="size-3.5" aria-hidden />
                  Retry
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
          title="Workspace tools unavailable"
          description={error.message}
          control={
            <Button size="sm" variant="outline" onClick={onRetry}>
              <RefreshCwIcon className="size-3.5" aria-hidden />
              Retry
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
            Retry
          </Button>
        }
      />
    </SettingsSection>
  );
}
