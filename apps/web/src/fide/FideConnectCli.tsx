import { readConnectAuthorizeRequest } from "@t3tools/shared/connectAuth";
import { useMutation } from "convex/react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { StandalonePage, StandalonePageHeader } from "~/components/ui/standalone-page";
import { cloudApi, cloudErrorMessage } from "./convexApi";
import { FideConnectAccountGate, FideConnectPage, FideConnectSignOut } from "./FideConnectPage";
import { FideConnectTargetFields, useFideConnectTarget } from "./FideConnectTarget";
import { authorizeCliRequest } from "./fideConnect";

/**
 * `/connect`: the page `fide connect` (or stock `t3 connect login`) opens. The CLI sends its PKCE
 * request in the URL fragment, and waits on a loopback listener for the code this page redirects to.
 */
export function FideConnectCliSurface() {
  const [request] = useState(() => readConnectAuthorizeRequest(new URL(window.location.href)));
  const approvePkce = useMutation(cloudApi.cliOAuth.approvePkce);
  const connectTarget = useFideConnectTarget();
  const [phase, setPhase] = useState<
    | { readonly _tag: "idle" }
    | { readonly _tag: "busy" }
    | { readonly _tag: "returning" }
    | {
        readonly _tag: "failed";
        readonly message: string;
      }
  >({ _tag: "idle" });

  if (!request) {
    return (
      <StandalonePage>
        <StandalonePageHeader
          context="Authorization request"
          title="This connect link is incomplete"
          description="The link is missing its authorization request. Re-run `fide connect` in your terminal and open the freshly printed URL."
        />
      </StandalonePage>
    );
  }

  async function authorize() {
    const { target } = connectTarget;
    if (!request || !target) return;
    setPhase({ _tag: "busy" });
    try {
      const callbackUrl = await authorizeCliRequest(approvePkce, request, target);
      setPhase({ _tag: "returning" });
      window.location.assign(callbackUrl);
    } catch (cause) {
      setPhase({
        _tag: "failed",
        message: cloudErrorMessage(cause, "Could not authorize your terminal."),
      });
    }
  }

  return (
    <FideConnectPage
      context="Browser authorization"
      title="Connecting your terminal"
      description="Authorize the terminal that opened this page."
    >
      <FideConnectAccountGate>
        {({ email }) => (
          <>
            <p className="text-sm">Signed in as {email}</p>
            <FideConnectTargetFields
              state={connectTarget}
              disabled={phase._tag !== "idle" && phase._tag !== "failed"}
              idPrefix="fide-connect"
            />
            {phase._tag === "failed" ? (
              <p role="alert" className="text-sm text-destructive">
                {phase.message}
              </p>
            ) : null}
            {phase._tag === "returning" ? (
              <p className="text-sm text-muted-foreground">Returning to your terminal…</p>
            ) : (
              <>
                <Button
                  type="button"
                  size="lg"
                  disabled={phase._tag === "busy" || !connectTarget.target}
                  onClick={() => void authorize()}
                >
                  {phase._tag === "busy" ? "Authorizing…" : "Authorize"}
                </Button>
                <FideConnectSignOut label="Use a different account" />
              </>
            )}
          </>
        )}
      </FideConnectAccountGate>
    </FideConnectPage>
  );
}
