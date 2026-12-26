import { lazy, Suspense, useLayoutEffect, type ReactNode } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import type { ToolsMcpPanelProps, ToolsTabRenderProps } from "~/extensions/types";
import { FideWorkspaceSelector } from "./FideAccountMenu";
import { FideToolsSettingsPanel } from "./FideToolsSettingsPanel";
const LazySkillsPanel = lazy(() =>
  import("./SkillsPanel").then((module) => ({ default: module.SkillsPanel })),
);
import { ToolsFilters } from "./ToolsFilters";
import { ToolsLoading } from "./ToolsLoading";
import { gatewayTabHash, skillDetail, type GatewayTab } from "./gateway/gatewayTabs";
import { GatewayTools } from "./gateway/lazyGatewayTools";
import { useFide } from "./useFide";

const TAB_LABELS: Record<GatewayTab | "Servers", string> = {
  Apps: "Apps",
  Accounts: "Accounts",
  Servers: "Workspace servers",
};

export function FideToolsEligibility({
  onChange,
}: {
  readonly onChange: (eligible: boolean) => void;
}) {
  const { workspace, session } = useFide();
  const eligible = Boolean(workspace && session.id);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report reactive Fide Tools eligibility to the host before paint
  useLayoutEffect(() => {
    onChange(eligible);
    return () => {
      onChange(false);
    };
  }, [eligible, onChange]);
  return null;
}

export function FideToolsFilterScope({ children }: { readonly children: ReactNode }) {
  const { workspace, session } = useFide();
  return (
    <ToolsFilters key={JSON.stringify([session.id, workspace?.publicId])}>{children}</ToolsFilters>
  );
}

export function FideWorkspaceScopeHeader() {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 text-sm text-muted-foreground sm:px-4">
      <span className="shrink-0">Applying settings for</span>
      <FideWorkspaceSelector />
    </div>
  );
}

function FideGatewayPanel({
  panel,
  containerKey,
  onOpenAppsTab,
}: {
  readonly panel: GatewayTab | "Servers";
  readonly containerKey: string;
  readonly onOpenAppsTab: () => void;
}) {
  const { workspace, session } = useFide();
  if (!workspace || !session.id) return null;
  const label = TAB_LABELS[panel];
  return (
    <SettingsPageContainer key={containerKey} showScope={false}>
      <RenderErrorBoundary
        resetKeys={[session.id, workspace.publicId, workspace.role, panel]}
        fallback={
          <>
            <p role="alert">{`Could not load ${label}. Reopen Settings to retry.`}</p>
            {panel === "Servers" ? (
              <>
                <div className="flex">
                  <FideWorkspaceSelector />
                </div>
                <FideToolsSettingsPanel />
              </>
            ) : null}
          </>
        }
      >
        <Suspense fallback={<ToolsLoading label={`Loading ${label}`} />}>
          <GatewayTools
            key={JSON.stringify([session.id, workspace.publicId, workspace.role, panel])}
            workspace={workspace}
            active={panel}
            onOpenAppsTab={onOpenAppsTab}
          />
        </Suspense>
      </RenderErrorBoundary>
    </SettingsPageContainer>
  );
}

export function FideToolsMcpPanel({ Original, hasTabs, navigateTab }: ToolsMcpPanelProps) {
  const { workspace, session } = useFide();
  if (!workspace || !session.id) {
    return <Original showScope={!hasTabs} />;
  }
  return (
    <FideGatewayPanel
      panel="Servers"
      containerKey="mcp"
      onOpenAppsTab={() => navigateTab(gatewayTabHash("Apps"))}
    />
  );
}

export function FideSkillsTab({ hash }: ToolsTabRenderProps) {
  return (
    <Suspense fallback={<ToolsLoading label="Loading Skills" />}>
      <LazySkillsPanel selected={skillDetail(hash)} />
    </Suspense>
  );
}

export function FideAppsTab({ navigateTab }: ToolsTabRenderProps) {
  return (
    <FideGatewayPanel
      panel="Apps"
      containerKey="Apps"
      onOpenAppsTab={() => navigateTab(gatewayTabHash("Apps"))}
    />
  );
}

export function FideAccountsTab({ navigateTab }: ToolsTabRenderProps) {
  return (
    <FideGatewayPanel
      panel="Accounts"
      containerKey="Accounts"
      onOpenAppsTab={() => navigateTab(gatewayTabHash("Apps"))}
    />
  );
}
