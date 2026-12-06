import type { EnvironmentId, McpGatewayServer, McpServerConfig } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useMcpSignInDialog } from "../../components/chat/McpSignInDialog";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * Fetches upstream's MCP gateway server statuses for one environment so `ToolsSettings.tsx`
 * can attach OAuth sign-in controls and icons to environment-level HTTP servers.
 */
export function useFideGatewayServers(environmentId: EnvironmentId, enabled: boolean) {
  const m = useMessages();
  const query = useEnvironmentQuery(
    enabled ? serverEnvironment.mcpGatewayServers({ environmentId, input: {} }) : null,
    m,
  );
  const byName = new Map<string, McpGatewayServer>();
  for (const server of query.data?.servers ?? []) {
    byName.set(server.name, server);
  }
  return { byName, refresh: query.refresh };
}

/** Human-readable gateway sign-in status line matching upstream `ToolsSettingsPanel`. */
export function FideMcpGatewayStatus({
  server,
  config,
}: {
  readonly server: McpGatewayServer;
  readonly config: McpServerConfig;
}) {
  // Without an OAuth sign-in, the Labs switch changes nothing for the server.
  const unavailable =
    server.unavailable === "labs-off" &&
    (server.signIn === "no-sign-in" || server.signIn === "unreachable")
      ? undefined
      : server.unavailable;
  switch (unavailable) {
    case "turned-off":
      return server.signIn === "signed-in"
        ? "Turned off in settings. Fide still holds its sign-in."
        : "Turned off in settings.";
    case "runs-locally":
      return "Runs on this machine; agents start it themselves.";
    case "insecure-address":
      return "Plain HTTP to another machine; Fide won't send it a sign-in.";
    case "labs-off":
      return server.signIn === "signed-in"
        ? "Signed in. Turn on Labs → MCP gateway for agents to use it."
        : "Turn on Labs → MCP gateway to sign in here.";
    case undefined:
      switch (server.signIn) {
        case "signed-in":
          return "Signed in. Every agent reaches it through Fide.";
        case "signed-out":
          return "Signs in with OAuth. Sign in once and every agent can use it.";
        case "unreachable":
          return "Couldn't reach it to check for a sign-in.";
        case "no-sign-in":
          return config.transport.type === "http" && config.transport.headers.length > 0
            ? "Uses the headers set here. Every agent gets it."
            : "Needs no sign-in. Every agent gets it.";
      }
  }
}

/**
 * Sign in / Sign out / Check again button + OAuth sign-in dialog for one environment-level
 * MCP server row inside `ToolsSettings.tsx`.
 */
export function FideMcpGatewaySignInControl({
  environmentId,
  server,
  signInNext,
  onSignInNextHandled,
  onRecheck,
}: {
  readonly environmentId: EnvironmentId;
  readonly server: McpGatewayServer;
  readonly signInNext: boolean;
  readonly onSignInNextHandled: () => void;
  readonly onRecheck: () => void;
}) {
  const m = useMessages();
  const canManage = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const [signingOut, setSigningOut] = useState(false);
  const input = { server: server.name };

  const { begin, dialog } = useMcpSignInDialog({
    server: server.name,
    start: async () => {
      const result = await start({ environmentId, input });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({ environmentId, input: { ...input, callbackUrl } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value };
    },
  });

  const offersSignIn = server.signIn === "signed-out" && server.unavailable === undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-starts OAuth sign-in when a newly added HTTP server advertises one
  useEffect(() => {
    if (!signInNext) return;
    onSignInNextHandled();
    if (offersSignIn && canManage) void begin();
  }, [signInNext, offersSignIn, canManage, begin, onSignInNextHandled]);

  const leave = async () => {
    setSigningOut(true);
    const result = await signOut({ environmentId, input });
    setSigningOut(false);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: `Couldn't sign out of ${server.name}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : { type: "success", title: `Signed out of ${server.name}` },
    );
  };

  if (!canManage) return null;

  return (
    <>
      {server.signIn === "signed-in" ? (
        <Button
          variant="outline"
          size="xs"
          disabled={signingOut}
          aria-busy={signingOut}
          aria-label={`Sign out of ${server.name}`}
          onClick={() => void leave()}
        >
          {signingOut ? "Signing out…" : "Sign out"}
        </Button>
      ) : offersSignIn ? (
        <Button
          size="xs"
          aria-label={`Sign in to ${server.name}`}
          onClick={() => void begin()}
        >
          Sign in
        </Button>
      ) : server.signIn === "unreachable" ? (
        <Button
          variant="outline"
          size="xs"
          aria-label={`Check ${server.name} again`}
          onClick={onRecheck}
        >
          Check again
        </Button>
      ) : null}
      {dialog}
    </>
  );
}
