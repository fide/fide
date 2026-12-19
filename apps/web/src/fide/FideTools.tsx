import { T, useGT } from "gt-react";
import { Suspense } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { Button } from "~/components/ui/button";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { useFideCloud } from "./FideCloudProvider";
import { FideWorkspaceSelector } from "./FideAccountMenu";

import { GatewayTools, gatewayTabs, type GatewayTab } from "./gateway/lazyGatewayTools";

export function FideTools() {
  const gt = useGT();
  const { workspace, session } = useFideCloud();
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  if (!workspace || !session.id) return <ToolsSettingsPanel />;
  const labels = { Apps: gt`Apps`, Accounts: gt`Accounts`, Connections: gt`Connections` };
  const active = gatewayTabs.find((tab) => tab.toLowerCase() === hash);
  const show = (tab?: GatewayTab) =>
    void navigate({
      hash: tab?.toLowerCase() ?? "",
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
    });
  return (
    <>
      <WorkspacePageContainer className="flex-row flex-wrap items-center gap-2 border-b py-3">
        <Button
          size="sm"
          variant={active ? "ghost" : "secondary"}
          aria-pressed={!active}
          onClick={() => show()}
        >
          <T>MCP servers</T>
        </Button>
        <div className="flex flex-wrap items-center gap-1 border-s ps-2 [--workspace-titlebar-content-left:0px]">
          <FideWorkspaceSelector onBackdrop={false} />
          {gatewayTabs.map((tab) => (
            <Button
              key={tab}
              size="sm"
              variant={active === tab ? "secondary" : "ghost"}
              aria-pressed={active === tab}
              onClick={() => show(tab)}
            >
              {labels[tab]}
            </Button>
          ))}
        </div>
      </WorkspacePageContainer>
      {!active ? (
        <ToolsSettingsPanel />
      ) : (
        <RenderErrorBoundary
          resetKeys={[session.id, workspace.publicId, workspace.role, active]}
          fallback={
            <p role="alert">{gt`Could not load ${{ tab: labels[active] }}. Reopen Settings to retry.`}</p>
          }
        >
          <Suspense fallback={<p role="status">{gt`Loading ${{ tab: labels[active] }}…`}</p>}>
            <GatewayTools
              key={JSON.stringify([session.id, workspace.publicId, workspace.role, active])}
              workspace={workspace}
              active={active}
              onOpenAppsTab={() => show("Apps")}
            />
          </Suspense>
        </RenderErrorBoundary>
      )}
    </>
  );
}
