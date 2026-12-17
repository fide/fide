import { useFideAuth } from "@fide-work/auth/react";
import { useMutation } from "convex/react";
import { type FormEvent, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cloudApi, type CliAuthorizationOutcome, cloudErrorMessage } from "./convexApi";
import { FideConnectAccountGate, FideConnectPage, FideConnectSignOut } from "./FideConnectPage";
import { FideField } from "./FideField";
import { FideConnectTargetFields, useFideConnectTarget } from "./FideConnectTarget";
import {
  frontendConfirmationCode,
  isWellFormedDeviceUserCode,
  readDeviceUserCode,
} from "./fideConnect";

/**
 * `/connect/device`: the `verification_uri` the stock CLI prints for device sign-in. The CLI's
 * `verification_uri_complete` fills in the code; opening the bare address means typing it.
 */
export function FideConnectDeviceSurface() {
  const id = new URL(window.location.href).searchParams.get("frontend");
  return id === null ? <FideTerminalApproval /> : <FideFrontendApproval key={id} requestId={id} />;
}

function FideTerminalApproval() {
  const respondDevice = useMutation(cloudApi.cliOAuth.respondDevice);
  // A code from the URL only fills the field. RFC 8628 §5.4: the person must confirm it matches
  // their terminal before anything is sent, or a crafted link could authorize an attacker's device.
  const [code, setCode] = useState(() => readDeviceUserCode(new URL(window.location.href)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<CliAuthorizationOutcome | null>(null);
  const connectTarget = useFideConnectTarget();

  async function respond(approve: boolean) {
    setError(null);
    if (!isWellFormedDeviceUserCode(code)) {
      setError("Enter the 8-letter code from your terminal, like BCDF-GHJK.");
      return;
    }
    // A denial links nothing, so only an approval needs the workspace and access mode.
    const { target } = connectTarget;
    if (approve && !target) {
      setError("Choose a workspace for this machine.");
      return;
    }
    setBusy(true);
    try {
      const result = await respondDevice({
        userCode: code.trim(),
        approve,
        ...(approve && target ? target : {}),
      });
      if (result.status === "invalid") {
        setError(
          "That code is incorrect or has expired. Check the code in your terminal, or start sign-in again.",
        );
      } else {
        setOutcome(result.status);
      }
    } catch (cause) {
      setError(cloudErrorMessage(cause, "Could not respond to this request."));
    }
    setBusy(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void respond(true);
  }

  return (
    <FideConnectPage
      context="Device authorization"
      title="Authorize a terminal"
      description="Enter the code your terminal shows, then approve or deny it."
    >
      <FideConnectAccountGate>
        {({ email }) =>
          outcome ? (
            <p role="status" className="text-sm">
              {outcome === "approved"
                ? "Authorized. Return to your terminal."
                : "Denied. Your terminal was not authorized."}
            </p>
          ) : (
            <form onSubmit={submit} aria-busy={busy} className="flex flex-col gap-4">
              <p className="text-sm">Signed in as {email}</p>
              <FideField id="fide-device-code" label="Device code">
                <Input
                  id="fide-device-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  required
                  disabled={busy}
                />
              </FideField>
              <FideConnectTargetFields
                state={connectTarget}
                disabled={busy}
                idPrefix="fide-device"
              />
              <p className="text-xs text-muted-foreground">
                Only approve a sign-in you just started.
              </p>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="lg"
                  className="flex-1"
                  disabled={busy || !code.trim() || !connectTarget.target}
                >
                  Approve
                </Button>
                <Button
                  type="button"
                  size="lg"
                  variant="outline"
                  className="flex-1"
                  disabled={busy || !code.trim()}
                  onClick={() => void respond(false)}
                >
                  Deny
                </Button>
              </div>
              <FideConnectSignOut label="Use a different account" />
            </form>
          )
        }
      </FideConnectAccountGate>
    </FideConnectPage>
  );
}

function FideFrontendApproval({ requestId }: { readonly requestId: string }) {
  const { authClient } = useFideAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const code = frontendConfirmationCode(requestId);

  async function respond(email: string, approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      const result = await authClient.$fetch<{ success: boolean }>("/frontend/respond", {
        method: "POST",
        body: { requestId, approve, email },
      });
      if (!result.data?.success) {
        setError(
          "This request expired, was already answered, or your account changed. Start again in the desktop app.",
        );
      } else {
        setOutcome(approve ? "Approved. Return to the desktop app." : "Sign-in denied.");
      }
    } catch {
      setError("Could not reach Fide. Please try again.");
    }
    setBusy(false);
  }

  return (
    <FideConnectPage
      context="Device authorization"
      title="Sign in to the Fide frontend"
      description="This gives the custom frontend access to your Fide account and workspaces for one hour."
    >
      {!code ? (
        <p role="alert">Invalid request. Start again in the desktop app.</p>
      ) : outcome ? (
        <p role="status">{outcome}</p>
      ) : (
        <FideConnectAccountGate>
          {({ email }) => (
            <>
              <p className="text-sm">
                Only approve if you started sign-in in your desktop app and it shows this code.
              </p>
              <strong className="text-center font-mono text-2xl">{code}</strong>
              <div className="flex gap-2">
                <Button
                  disabled={busy}
                  className="flex-1"
                  onClick={() => void respond(email, true)}
                >
                  Continue as {email}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void respond(email, false)}
                >
                  Deny
                </Button>
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <FideConnectSignOut label="Use a different account" />
            </>
          )}
        </FideConnectAccountGate>
      )}
    </FideConnectPage>
  );
}
