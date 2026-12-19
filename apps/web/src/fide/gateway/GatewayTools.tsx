import { useAtomMount } from "@effect/atom-react";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import type { GatewayTab } from "./lazyGatewayTools";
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
    | { readonly active: GatewayTab; readonly onOpenAppsTab: () => void }
  ),
) {
  if (!props.active) return <GatewayPrefetch workspace={props.workspace} />;
  const { active, workspace, onOpenAppsTab } = props;
  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"
      data-settings-page-scroll
    >
      <WorkspacePageContainer>
        {active === "Apps" ? (
          <GatewayAppsTab workspace={workspace} />
        ) : active === "Accounts" ? (
          <GatewayAccountsTab workspace={workspace} onOpenAppsTab={onOpenAppsTab} />
        ) : (
          <GatewayConnectionsTab workspace={workspace} />
        )}
      </WorkspacePageContainer>
    </div>
  );
}
