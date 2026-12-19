import { T, useGT } from "gt-react";
import { Suspense } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import { SettingsScopeSentence } from "~/components/settings/SettingsScopeSentence";
import { Button } from "~/components/ui/button";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { useFideCloud } from "./FideCloudProvider";
import { SkillsPanel } from "./SkillsPanel";
import { FideWorkspaceSelector } from "./FideAccountMenu";

import { GatewayTools } from "./gateway/lazyGatewayTools";
import { gatewayTabs, gatewayTabHash, type GatewayTab } from "./gateway/gatewayTabs";

export function FideTools() {
  const gt = useGT();
  const { workspace, session } = useFideCloud();
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  if (!workspace || !session.id)
    return (
      <SettingsPageContainer>
        <ToolsSettingsPanel />
      </SettingsPageContainer>
    );
  const labels = { Apps: gt`Apps`, Accounts: gt`Accounts`, Connections: gt`Connections` };
  const skills = hash === "skills";
  const active = gatewayTabs.find((tab) => gatewayTabHash(tab) === hash);
  const show = (tab?: GatewayTab | "Skills") =>
    void navigate({
      hash: tab === "Skills" ? "skills" : tab ? gatewayTabHash(tab) : "",
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
    });
  return (
    <SettingsPageContainer showScope={false}>
      <div className="flex flex-wrap items-center gap-2 border-b pb-3">
        <Button
          size="sm"
          variant={active || skills ? "ghost" : "secondary"}
          aria-pressed={!active && !skills}
          onClick={() => show()}
        >
          <T>MCP servers</T>
        </Button>
        <Button
          size="sm"
          variant={skills ? "secondary" : "ghost"}
          aria-pressed={skills}
          onClick={() => show("Skills")}
        >
          <T>Skills</T>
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
      </div>
      {!active ? (
        <>
          <SettingsScopeSentence />
          {skills ? <SkillsPanel /> : <ToolsSettingsPanel />}
        </>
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
    </SettingsPageContainer>
  );
}
