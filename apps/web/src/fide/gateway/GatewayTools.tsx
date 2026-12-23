import { useAtomMount } from "@effect/atom-react";
import type { GatewayTab } from "./gatewayTabs";
import type { FideWorkspace } from "../workspaceApi";
import { GatewayAccountsTab } from "./GatewayAccountsTab";
import { GatewayAppsTab } from "./GatewayAppsTab";
import { GatewayConnectionsTab } from "./GatewayConnectionsTab";
import { useGatewayAtoms } from "./gatewayQueries";

function GatewayPrefetch({ workspace }: { readonly workspace: FideWorkspace }) {
  // Accounts also loads the Apps directory. These subscriptions do not poll.
  const queries = useGatewayAtoms();
  useAtomMount(queries.gatewayAccountsAtom(workspace.publicId));
  useAtomMount(queries.gatewayConnectionsAtom(workspace.publicId));
  useAtomMount(queries.gatewayConnectedClientsAtom(workspace.publicId));
  return null;
}

export default function GatewayTools(
  props: {
    readonly workspace: FideWorkspace;
  } & (
    | { readonly active?: never }
    | { readonly active: GatewayTab | "Servers"; readonly onOpenAppsTab: () => void }
  ),
) {
  if (!props.active) return <GatewayPrefetch workspace={props.workspace} />;
  const { active, workspace, onOpenAppsTab } = props;
  if (active === "Apps") return <GatewayAppsTab workspace={workspace} />;
  if (active === "Accounts") {
    return <GatewayAccountsTab workspace={workspace} onOpenAppsTab={onOpenAppsTab} />;
  }
  return <GatewayConnectionsTab workspace={workspace} />;
}
