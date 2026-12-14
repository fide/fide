import type { EnvironmentId } from "@t3tools/contracts";
import { ExternalLinkIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { ensureLocalApi } from "~/localApi";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";

import { FideSharedCredentialWarning } from "../FideAccessModeChoice";
import {
  failureMessage,
  oauthCompleteCommand,
  oauthSignOutCommand,
  oauthStartCommand,
  oauthWaitCommand,
  pluginCommandOptions,
} from "./pluginCommands";
import { isUnsupportedPluginRpc, type OAuthMcpServerRow } from "./pluginScope";

interface ActiveSignInFlow {
  readonly flowId: string;
  readonly authorizationUrl: string;
  readonly redirectUri: string;
}

/**
 * Per-server OAuth status and sign-in controls (browser PKCE callback + redirect-URL paste fallback,
 * reconnect, and sign out) for one remote plugin MCP server on one environment.
 */
export function PluginOAuthRow(props: {
  readonly environmentId: EnvironmentId;
  readonly pluginName: string;
  readonly server: OAuthMcpServerRow;
  readonly disabled?: boolean;
  readonly onChanged: () => void;
}) {
  const httpBaseUrl = useEnvironmentHttpBaseUrl(props.environmentId);
  const runStart = useAtomCommand(oauthStartCommand, pluginCommandOptions);
  const runWait = useAtomCommand(oauthWaitCommand, pluginCommandOptions);
  const runComplete = useAtomCommand(oauthCompleteCommand, pluginCommandOptions);
  const runSignOut = useAtomCommand(oauthSignOutCommand, pluginCommandOptions);

  const [activeFlow, setActiveFlow] = useState<ActiveSignInFlow | null>(null);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [working, setWorking] = useState<"starting" | "completing" | "signing-out" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeFlowIdRef = useRef<string | null>(null);

  const callbackOrigin = (() => {
    if (httpBaseUrl === null) return undefined;
    try {
      return new URL(httpBaseUrl).origin;
    } catch {
      return undefined;
    }
  })();

  const cancel = () => {
    activeFlowIdRef.current = null;
    setActiveFlow(null);
    setRedirectUrl("");
    setError(null);
  };

  const start = async () => {
    if (working !== null) return;
    setWorking("starting");
    setError(null);
    const outcome = await runStart({
      environmentId: props.environmentId,
      input: {
        name: props.pluginName,
        server: props.server.name,
        ...(callbackOrigin === undefined ? {} : { callbackOrigin }),
      },
    });
    setWorking(null);
    if (outcome._tag === "Failure") {
      setError(
        isUnsupportedPluginRpc(outcome.cause)
          ? "Update Fide on this environment to sign in to OAuth plugins."
          : failureMessage(outcome),
      );
      return;
    }
    const flow = outcome.value;
    activeFlowIdRef.current = flow.flowId;
    setActiveFlow(flow);
    setRedirectUrl("");
    void ensureLocalApi()
      .shell.openExternal(flow.authorizationUrl)
      .catch(() => undefined);

    const waited = await runWait({
      environmentId: props.environmentId,
      input: { flowId: flow.flowId },
    });
    if (activeFlowIdRef.current !== flow.flowId) return;
    activeFlowIdRef.current = null;
    setActiveFlow(null);
    setRedirectUrl("");
    if (waited._tag === "Failure") {
      setError(failureMessage(waited));
      return;
    }
    props.onChanged();
  };

  const completePaste = async () => {
    if (activeFlow === null || working !== null) return;
    const trimmed = redirectUrl.trim();
    if (trimmed === "") {
      setError("Paste the full redirect URL from your browser's address bar.");
      return;
    }
    setWorking("completing");
    setError(null);
    const outcome = await runComplete({
      environmentId: props.environmentId,
      input: { flowId: activeFlow.flowId, redirectUrl: trimmed },
    });
    setWorking(null);
    if (outcome._tag === "Failure") {
      setError(failureMessage(outcome));
      return;
    }
    activeFlowIdRef.current = null;
    setActiveFlow(null);
    setRedirectUrl("");
    props.onChanged();
  };

  const signOut = async () => {
    if (working !== null) return;
    setWorking("signing-out");
    setError(null);
    const outcome = await runSignOut({
      environmentId: props.environmentId,
      input: { name: props.pluginName, server: props.server.name },
    });
    setWorking(null);
    if (outcome._tag === "Failure") {
      setError(failureMessage(outcome));
      return;
    }
    props.onChanged();
  };

  const busy = props.disabled === true || working !== null;
  const badge =
    props.server.state === "connected" ? (
      <Badge size="sm" variant="success">
        Signed in
      </Badge>
    ) : props.server.state === "needs-auth" ? (
      <Badge size="sm" variant="warning">
        {props.server.hasGrant ? "Reconnect required" : "Sign in required"}
      </Badge>
    ) : (
      <Badge size="sm" variant="outline">
        Not signed in
      </Badge>
    );

  return (
    <div className="space-y-1.5 rounded-md border bg-background px-2.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-xs">
          <span className="truncate font-medium text-foreground">{props.server.name}</span>
          {badge}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {activeFlow !== null ? (
            <>
              <a
                href={activeFlow.authorizationUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground underline hover:text-foreground"
              >
                Open sign-in page
                <ExternalLinkIcon className="size-3" />
              </a>
              <Button size="xs" variant="ghost-muted" onClick={cancel}>
                Cancel
              </Button>
            </>
          ) : props.server.state === "connected" ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void signOut()}
            >
              {working === "signing-out" ? "Signing out…" : "Sign out"}
            </Button>
          ) : (
            <>
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void start()}>
                {working === "starting"
                  ? "Starting…"
                  : props.server.hasGrant
                    ? "Reconnect"
                    : "Sign in"}
              </Button>
              {props.server.hasGrant ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  onClick={() => void signOut()}
                >
                  {working === "signing-out" ? "Signing out…" : "Sign out"}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {props.server.state !== "connected" ? (
        <FideSharedCredentialWarning environmentId={props.environmentId} />
      ) : null}

      {props.server.problem && activeFlow === null ? (
        <p className="text-xs text-warning">{props.server.problem}</p>
      ) : null}

      {activeFlow !== null ? (
        <form
          className="space-y-1.5 border-t border-border/50 pt-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void completePaste();
          }}
        >
          <p className="text-2xs text-muted-foreground">
            Finish signing in in your browser. If the redirect cannot reach this environment, paste
            the redirected URL below:
          </p>
          <div className="flex items-center gap-1.5">
            <Input
              size="sm"
              type="url"
              value={redirectUrl}
              disabled={working === "completing"}
              placeholder={`${activeFlow.redirectUri}?code=...&state=...`}
              aria-label={`Redirect URL for ${props.server.name}`}
              onChange={(event) => {
                setRedirectUrl(event.target.value);
                setError(null);
              }}
            />
            <Button size="xs" type="submit" disabled={working === "completing"}>
              {working === "completing" ? "Completing…" : "Complete"}
            </Button>
          </div>
        </form>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
