import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState, type ComponentType, type ReactNode } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { SettingsScopeSentence } from "~/components/settings/SettingsScopeSentence";
import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";
import { Button } from "~/components/ui/button";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { useStableCallback } from "~/hooks/useStableCallback";
import { PassthroughErrorBoundary } from "./host";
import { registeredExtensions } from "./registry";
import type {
  EligibilityComponent,
  ExtensionToolsMcpReplacement,
  ExtensionToolsTab,
  FrontendExtension,
} from "./types";
import {
  matchesToolsTabHash,
  qualifyContributionId,
  resolveToolsScopeHash as resolveToolsScopeHashForExtensions,
} from "./validate";

interface QualifiedToolsTab {
  readonly qualifiedId: string;
  readonly extensionId: string;
  readonly tab: ExtensionToolsTab;
}

function collectToolsTabs(extensions: readonly FrontendExtension[]): readonly QualifiedToolsTab[] {
  return extensions.flatMap((extension) =>
    (extension.contribute?.toolsTabs ?? []).map((tab) => ({
      qualifiedId: qualifyContributionId(extension.id, tab.id),
      extensionId: extension.id,
      tab,
    })),
  );
}

function TabEligibilityBridge({
  qualifiedId,
  Eligibility,
  onChange,
}: {
  readonly qualifiedId: string;
  readonly Eligibility: EligibilityComponent;
  readonly onChange: (id: string, visible: boolean) => void;
}) {
  const handleChange = useStableCallback((visible: boolean) => {
    onChange(qualifiedId, visible);
  });
  return <Eligibility onChange={handleChange} />;
}

function ToolsWrappers({
  extensions,
  children,
}: {
  readonly extensions: readonly FrontendExtension[];
  readonly children: ReactNode;
}) {
  const wrappers = extensions.flatMap((extension) =>
    (extension.contribute?.toolsWrapper ?? []).map(({ id, value: Wrapper }) => ({
      qualifiedId: qualifyContributionId(extension.id, id),
      Wrapper,
    })),
  );
  return wrappers.reduceRight<ReactNode>((acc, { qualifiedId, Wrapper }) => {
    return (
      <PassthroughErrorBoundary key={qualifiedId} fallbackChildren={acc}>
        <Wrapper>{acc}</Wrapper>
      </PassthroughErrorBoundary>
    );
  }, children);
}

export function ToolsSettingsView({
  hash,
  navigateTab,
  extensions = registeredExtensions,
  DefaultMcpPanel = ToolsSettingsPanel,
  ScopeHeader = SettingsScopeSentence,
}: {
  readonly hash: string;
  readonly navigateTab: (nextHash: string, state?: unknown) => void;
  readonly extensions?: readonly FrontendExtension[];
  readonly DefaultMcpPanel?: ComponentType<{ readonly showScope?: boolean }>;
  readonly ScopeHeader?: ComponentType;
}) {
  const allTabs = collectToolsTabs(extensions);
  const mcpOwner = extensions.find((extension) => extension.replace?.toolsMcpPanel);
  const mcpReplacement: ExtensionToolsMcpReplacement | undefined = mcpOwner?.replace?.toolsMcpPanel;

  const [dynamicVisibility, setDynamicVisibility] = useState<Readonly<Record<string, boolean>>>({});
  const [mcpEligible, setMcpEligible] = useState<boolean>(() =>
    Boolean(mcpReplacement && !mcpReplacement.Eligibility),
  );

  const handleTabVisibilityChange = useStableCallback((id: string, visible: boolean) => {
    setDynamicVisibility((current) =>
      current[id] === visible ? current : { ...current, [id]: visible },
    );
  });

  const handleMcpEligibilityChange = useStableCallback((eligible: boolean) => {
    setMcpEligible(eligible);
  });

  const observers = (
    <>
      {allTabs.map(({ qualifiedId, tab }) =>
        tab.Eligibility ? (
          <RenderErrorBoundary key={qualifiedId} fallback={null}>
            <TabEligibilityBridge
              qualifiedId={qualifiedId}
              Eligibility={tab.Eligibility}
              onChange={handleTabVisibilityChange}
            />
          </RenderErrorBoundary>
        ) : null,
      )}
      {mcpReplacement?.Eligibility ? (
        <RenderErrorBoundary fallback={null}>
          <mcpReplacement.Eligibility onChange={handleMcpEligibilityChange} />
        </RenderErrorBoundary>
      ) : null}
    </>
  );

  const visibleTabs = allTabs.filter(({ qualifiedId, tab }) =>
    tab.Eligibility ? dynamicVisibility[qualifiedId] === true : true,
  );
  const useMcpReplacement = Boolean(
    mcpReplacement && (mcpReplacement.Eligibility ? mcpEligible : true),
  );

  if (visibleTabs.length === 0 && !useMcpReplacement) {
    return (
      <>
        {observers}
        <DefaultMcpPanel />
      </>
    );
  }

  const activeEntry = visibleTabs.find(({ tab }) => matchesToolsTabHash(tab, hash)) ?? null;
  const primaryTabs = visibleTabs.filter(({ tab }) => tab.group === "primary");
  const extensionTabs = visibleTabs.filter(({ tab }) => tab.group !== "primary");
  const ActiveHeader = activeEntry?.tab.Header;
  const hasTabs = visibleTabs.length > 0;

  const mcpBody =
    useMcpReplacement && mcpReplacement ? (
      <RenderErrorBoundary
        resetKeys={[hash, hasTabs]}
        fallback={<DefaultMcpPanel showScope={!hasTabs} />}
      >
        <mcpReplacement.Component
          Original={DefaultMcpPanel}
          hash={hash}
          hasTabs={hasTabs}
          navigateTab={navigateTab}
        />
      </RenderErrorBoundary>
    ) : (
      <DefaultMcpPanel showScope={!hasTabs} />
    );

  if (!hasTabs) {
    return (
      <>
        {observers}
        {mcpBody}
      </>
    );
  }

  return (
    <>
      {observers}
      <div className="scrollbar-gutter-both max-h-1/2 shrink-0 overflow-y-auto">
        <WorkspacePageContainer className="gap-3 pb-0">
          {ActiveHeader ? (
            <RenderErrorBoundary fallback={<ScopeHeader />}>
              <ActiveHeader />
            </RenderErrorBoundary>
          ) : (
            <ScopeHeader />
          )}
          <div className="border-b" />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={activeEntry ? "ghost" : "secondary"}
              aria-pressed={!activeEntry}
              onClick={() => navigateTab("")}
            >
              MCP servers
            </Button>
            {primaryTabs.map(({ qualifiedId, tab }) => {
              const selected = activeEntry?.qualifiedId === qualifiedId;
              return (
                <Button
                  key={qualifiedId}
                  size="sm"
                  variant={selected ? "secondary" : "ghost"}
                  aria-pressed={selected}
                  onClick={() => navigateTab(tab.hashSegment)}
                >
                  {tab.label}
                </Button>
              );
            })}
            {extensionTabs.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 border-s ps-2">
                {extensionTabs.map(({ qualifiedId, tab }) => {
                  const selected = activeEntry?.qualifiedId === qualifiedId;
                  return (
                    <Button
                      key={qualifiedId}
                      size="sm"
                      variant={selected ? "secondary" : "ghost"}
                      aria-pressed={selected}
                      onClick={() => navigateTab(tab.hashSegment)}
                    >
                      {tab.label}
                    </Button>
                  );
                })}
              </div>
            ) : null}
          </div>
          <div className="border-b" />
        </WorkspacePageContainer>
      </div>
      {activeEntry ? (
        <RenderErrorBoundary
          key={activeEntry.qualifiedId}
          resetKeys={[hash]}
          fallback={
            <WorkspacePageContainer>
              <p role="alert">{`Could not load ${activeEntry.tab.label}. Switch tabs or reopen Settings to retry.`}</p>
            </WorkspacePageContainer>
          }
        >
          <activeEntry.tab.Component hash={hash} navigateTab={navigateTab} />
        </RenderErrorBoundary>
      ) : (
        mcpBody
      )}
    </>
  );
}

function ToolsSettingsRouteContent({
  extensions,
}: {
  readonly extensions: readonly FrontendExtension[];
}) {
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const navigateTab = useStableCallback((nextHash: string, state?: unknown) => {
    void navigate({
      search: true,
      hash: nextHash,
      replace: true,
      resetScroll: false,
      hashScrollIntoView: false,
      ...(state !== undefined ? { state: state as never } : {}),
    });
  });

  return <ToolsSettingsView hash={hash} navigateTab={navigateTab} extensions={extensions} />;
}

export function ToolsSettingsHost({
  extensions = registeredExtensions,
}: {
  readonly extensions?: readonly FrontendExtension[];
}) {
  return (
    <ToolsWrappers extensions={extensions}>
      <ToolsSettingsRouteContent extensions={extensions} />
    </ToolsWrappers>
  );
}

export function resolveToolsScopeHash(location: {
  readonly pathname: string;
  readonly hash: string;
}): string {
  return resolveToolsScopeHashForExtensions(location, registeredExtensions);
}
