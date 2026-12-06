import { useFideAuth } from "@fide-work/auth/react";
import { useEffect, useState } from "react";

import {
  activateManagedRelayAuthentication,
  managedRelayAccountHandlers,
} from "~/cloud/managedAuth";
import { FideAccountPagesDialog } from "./FideAccountPagesDialog";
import { createFideRelayAccount, mintFideRelayToken } from "./fideRelayAccount";
import { useFideAccountId } from "./useFideAccountId";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";

/**
 * Sets the managed relay session from the signed-in Fide account and its active workspace, which is
 * what makes the workspace's environments appear. The session reads its tokens from
 * `relayToken.mint` and re-reads them before they expire. Switching workspaces replaces the session.
 */
export default function FideRelayAccountBridge() {
  const { convex } = useFideAuth();
  const { relayUserId: userId } = useFideAccountId();
  const { workspaces, workspace } = useFideActiveWorkspace();
  // Undefined until the list loads, null when the account has no workspace.
  const workspacePublicId = workspaces ? (workspace?.publicId ?? null) : undefined;
  const [account] = useState(() =>
    createFideRelayAccount({
      handlers: managedRelayAccountHandlers,
      activate: activateManagedRelayAuthentication,
      readToken: (workspace) => mintFideRelayToken(convex, workspace),
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the account for as long as this bridge is mounted, then releases the relay session
  useEffect(() => account.attach(), [account]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports each change of the signed-in account or its workspace to the relay account service
  useEffect(() => account.publish(userId, workspacePublicId), [account, userId, workspacePublicId]);
  return <FideAccountPagesDialog />;
}
