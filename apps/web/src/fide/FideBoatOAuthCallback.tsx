import { useNavigate } from "@tanstack/react-router";
import { useAction } from "convex/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { cloudApi, cloudErrorMessage } from "./convexApi";
import { FideConnectAccountGate, FideConnectPage } from "./FideConnectPage";
import { writeLastWorkspaceId } from "./workspaceUrl";

function readCallbackParams(search: string): {
  readonly code: string | null;
  readonly state: string | null;
  readonly providerError: string | null;
} {
  const params = new URLSearchParams(search);
  const error = params.get("error")?.trim() || null;
  const description = params.get("error_description")?.trim() || null;
  const providerError =
    error === "access_denied"
      ? "Boat sign-in was canceled."
      : description || (error ? `Boat sign-in failed (${error}).` : null);
  return {
    code: params.get("code")?.trim() || null,
    state: params.get("state")?.trim() || null,
    providerError,
  };
}

/** `/hosting/boat/callback`: completes the OAuth 2.0 + PKCE flow started from Hosting or New Sandbox. */
export function FideBoatOAuthCallbackSurface() {
  return (
    <FideConnectPage
      context="Sandbox hosting"
      title="Connect Boat account"
      description="Finishing Boat sign-in for your workspace."
    >
      <FideConnectAccountGate>{() => <BoatCallbackCompletion />}</FideConnectAccountGate>
    </FideConnectPage>
  );
}

function BoatCallbackCompletion() {
  const navigate = useNavigate();
  const completeOAuth = useAction(cloudApi.hostingAccounts.completeOAuth);
  const [params] = useState(() => readCallbackParams(window.location.search));
  const [error, setError] = useState<string | null>(() => {
    if (params.providerError) return params.providerError;
    if (!params.code || !params.state) {
      return "This Boat sign-in link is missing required parameters. Start signing in again.";
    }
    return null;
  });
  const started = useRef(false);

  const finishSignIn = useEffectEvent(async (code: string, state: string) => {
    try {
      const result = await completeOAuth({ code, state });
      // Settings routes without a workspace slug open the last workspace used on this device,
      // which may not be the one that started this sign-in.
      writeLastWorkspaceId(result.workspacePublicId);
      toastManager.add({
        type: "success",
        title: "Boat account connected",
        description: "Your Boat account is ready for cloud sandboxes.",
      });
      await navigate({
        to: result.returnTo === "new-sandbox" ? "/settings/connections" : "/settings/hosting",
        replace: true,
      });
    } catch (cause) {
      setError(
        cloudErrorMessage(cause, "Could not finish Boat sign-in. Start signing in again."),
      );
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exchanges the one-time Boat OAuth callback code once when the user is authenticated
  useEffect(() => {
    if (started.current || error || !params.code || !params.state) return;
    started.current = true;
    void finishSignIn(params.code, params.state);
  }, [error, params.code, params.state]);

  if (error) {
    return (
      <div className="flex flex-col items-start gap-4">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void navigate({ to: "/settings/hosting", replace: true })}
        >
          Back to hosting settings
        </Button>
      </div>
    );
  }

  return (
    <p role="status" className="text-sm text-muted-foreground">
      Connecting your Boat account…
    </p>
  );
}
