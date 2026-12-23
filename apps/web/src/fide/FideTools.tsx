import { ToolsFilters } from "./ToolsFilters";
import { ToolsLoading } from "./ToolsLoading";
import { Suspense } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import { SettingsScopeSentence } from "~/components/settings/SettingsScopeSentence";
import { Button } from "~/components/ui/button";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { useFideCloud } from "./useFideCloud";
import { SkillsPanel } from "./SkillsPanel";
import { FideWorkspaceSelector } from "./FideAccountMenu";
import { GatewayTools } from "./gateway/lazyGatewayTools";
import { skillDetail, gatewayTabs, gatewayTabHash, type GatewayTab } from "./gateway/gatewayTabs";

export function FideTools() {
  const { workspace, session } = useFideCloud();
  return (
    <ToolsFilters key={JSON.stringify([session.id, workspace?.publicId])}>
      <ToolsContent />
    </ToolsFilters>
  );
}

function ToolsContent() {
  const { workspace, session } = useFideCloud();
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  if (!workspace || !session.id)
    return (
      <SettingsPageContainer>
        <ToolsSettingsPanel />
      </SettingsPageContainer>
    );
  const labels = { Apps: "Apps", Accounts: "Accounts", Servers: "Workspace servers" };
  const skill = skillDetail(hash);
  const skills = hash === "skills" || skill !== null;
  const active = gatewayTabs.find((tab) => gatewayTabHash(tab) === hash);
  const show = (tab?: GatewayTab | "Skills") =>
    void navigate({
      search: true,
      hash: tab === "Skills" ? "skills" : tab ? gatewayTabHash(tab) : "",
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
    });
  const panel = active ?? "Servers";
  const gateway = (
    <RenderErrorBoundary
      resetKeys={[session.id, workspace.publicId, workspace.role, panel]}
      fallback={
        <>
          <p role="alert">{`Could not load ${labels[panel]}. Reopen Settings to retry.`}</p>
          {!active && (
            <>
              <div className="flex">
                <FideWorkspaceSelector />
              </div>
              <ToolsSettingsPanel />
            </>
          )}
        </>
      }
    >
      <Suspense fallback={<ToolsLoading label={`Loading ${labels[panel]}`} />}>
        <GatewayTools
          key={JSON.stringify([session.id, workspace.publicId, workspace.role, panel])}
          workspace={workspace}
          active={panel}
          onOpenAppsTab={() => show("Apps")}
        />
      </Suspense>
    </RenderErrorBoundary>
  );
  return (
    <>
      <div className="scrollbar-gutter-both max-h-1/2 shrink-0 overflow-y-auto">
        <WorkspacePageContainer className="gap-3 pb-0">
          {active ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 text-sm text-muted-foreground sm:px-4">
              <span className="shrink-0">Applying settings for</span>
              <FideWorkspaceSelector />
            </div>
          ) : (
            <SettingsScopeSentence />
          )}
          <div className="border-b" />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={active || skills ? "ghost" : "secondary"}
              aria-pressed={!active && !skills}
              onClick={() => show()}
            >
              MCP servers
            </Button>
            <Button
              size="sm"
              variant={skills ? "secondary" : "ghost"}
              aria-pressed={skills}
              onClick={() => show("Skills")}
            >
              Skills
            </Button>
            <div className="flex flex-wrap items-center gap-2 border-s ps-2">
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
          <div className="border-b" />
        </WorkspacePageContainer>
      </div>
      {skills ? (
        <SkillsPanel selected={skill} />
      ) : (
        <SettingsPageContainer key={active ?? "mcp"} showScope={false}>
          {gateway}
        </SettingsPageContainer>
      )}
    </>
  );
}
