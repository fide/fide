import type { EnvironmentId } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { useWorkspaceConnections } from "./FideWorkspaceConnectionSync";

/** The environment menu's remove item; one saved in the user's workspace list is removed across all of their devices. */
export function FideRemoveEnvironmentMenuLabel({
  environmentId,
  isRemoving,
  upstreamLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly isRemoving: boolean;
  readonly upstreamLabel: ReactNode;
}) {
  const connections = useWorkspaceConnections();
  const saved =
    connections?.saved.some((row) => row.kind === "relay" && row.id === environmentId) ?? false;
  if (isRemoving || !saved) return upstreamLabel;
  return "Remove from all your devices…";
}
