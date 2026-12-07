import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useState } from "react";

import {
  SettingsScopeProvider,
  useSettingsScope,
} from "~/components/settings/SettingsScopeContext";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import type { SettingsScopeSearch } from "~/components/settings/settingsScope";
import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";

import { ToolsSettings } from "./ToolsSettings";
import type { ToolsMcpSelection, ToolsSkillSelection, ToolsTab } from "./toolsSettings.logic";

type ScopeProjectGroup = Pick<SidebarProjectSnapshot, "projectKey"> & {
  readonly memberProjects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly physicalProjectKey: string;
  }>;
};

/**
 * Picks the initial Settings scope for a thread's Tools surface: the thread's project on its
 * environment (narrowed to its checkout if the same environment has multiple checkouts of the
 * group), or the thread's environment alone when there is no matching project.
 */
export function resolveInitialToolsScope(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  groups: readonly ScopeProjectGroup[],
): SettingsScopeSearch {
  if (projectId !== null) {
    for (const group of groups) {
      const member = group.memberProjects.find(
        (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
      );
      if (member !== undefined) {
        const sameEnvironmentCount = group.memberProjects.filter(
          (candidate) => candidate.environmentId === environmentId,
        ).length;
        return {
          project: group.projectKey,
          machine: environmentId,
          ...(sameEnvironmentCount > 1 ? { checkout: member.physicalProjectKey } : {}),
        };
      }
    }
  }
  return { machine: environmentId };
}

function applyScopeNarrowing(
  current: SettingsScopeSearch,
  environmentId: EnvironmentId | null | undefined,
): SettingsScopeSearch {
  if (environmentId === undefined) return current;
  if (environmentId === null) {
    return { ...current, machine: undefined, checkout: undefined };
  }
  if (current.machine === environmentId) return current;
  return { ...current, machine: environmentId, checkout: undefined };
}

function ToolsSurfaceBody({
  tab,
  selectedPlugin,
  installingPlugin,
  selectedMcp,
  selectedSkill,
  onSelectPlugin,
  onInstallPlugin,
  onSelectMcp,
  onSelectSkill,
  onTabChange,
}: {
  readonly tab: ToolsTab;
  readonly selectedPlugin: string | undefined;
  readonly installingPlugin: boolean;
  readonly selectedMcp: ToolsMcpSelection | undefined;
  readonly selectedSkill: ToolsSkillSelection | undefined;
  readonly onSelectPlugin: (name: string | undefined, environmentId?: EnvironmentId | null) => void;
  readonly onInstallPlugin: (open: boolean) => void;
  readonly onSelectMcp: (
    selection: ToolsMcpSelection | undefined,
    environmentId?: EnvironmentId,
  ) => void;
  readonly onSelectSkill: (
    selection: ToolsSkillSelection | undefined,
    environmentId?: EnvironmentId,
  ) => void;
  readonly onTabChange: (tab: ToolsTab) => void;
}) {
  const { scope, connectedEnvironments } = useSettingsScope();
  if (scope.kind === "unavailable") {
    return (
      <SettingsPageContainer scopeSentencePrefix="Tools for">
        <p className="text-sm text-muted-foreground">{scope.message}</p>
      </SettingsPageContainer>
    );
  }
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer scopeSentencePrefix="Tools for">
        <p className="text-sm text-muted-foreground">
          Reconnect {scope.label} to manage its tools.
        </p>
      </SettingsPageContainer>
    );
  }
  return (
    <ToolsSettings
      tab={tab}
      selectedPlugin={selectedPlugin}
      installingPlugin={installingPlugin}
      selectedMcp={selectedMcp}
      selectedSkill={selectedSkill}
      onSelectPlugin={onSelectPlugin}
      onInstallPlugin={onInstallPlugin}
      onSelectMcp={onSelectMcp}
      onSelectSkill={onSelectSkill}
      onTabChange={onTabChange}
    />
  );
}

/**
 * Right-panel surface mounting `ToolsSettings` with local tab/detail state and a scope
 * pre-populated from the current thread's environment and project.
 */
export function FideToolsSurface({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}) {
  const groups = useSettingsProjectGroups();
  const [scopeOverride, setScopeOverride] = useState<SettingsScopeSearch | null>(null);
  const [tab, setTab] = useState<ToolsTab>("plugins");
  const [selectedPlugin, setSelectedPlugin] = useState<string | undefined>(undefined);
  const [installingPlugin, setInstallingPlugin] = useState(false);
  const [selectedMcp, setSelectedMcp] = useState<ToolsMcpSelection | undefined>(undefined);
  const [selectedSkill, setSelectedSkill] = useState<ToolsSkillSelection | undefined>(undefined);

  const search = scopeOverride ?? resolveInitialToolsScope(environmentId, projectId, groups);

  const clearDetails = () => {
    setSelectedPlugin(undefined);
    setInstallingPlugin(false);
    setSelectedMcp(undefined);
    setSelectedSkill(undefined);
  };

  const narrowScope = (nextEnvironmentId: EnvironmentId | null | undefined) => {
    if (nextEnvironmentId === undefined) return;
    setScopeOverride((current) => applyScopeNarrowing(current ?? search, nextEnvironmentId));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <SettingsScopeProvider search={search} onChange={setScopeOverride}>
        <ToolsSurfaceBody
          tab={tab}
          selectedPlugin={selectedPlugin}
          installingPlugin={installingPlugin}
          selectedMcp={selectedMcp}
          selectedSkill={selectedSkill}
          onSelectPlugin={(name, targetEnvironmentId) => {
            clearDetails();
            setTab("plugins");
            setSelectedPlugin(name);
            narrowScope(targetEnvironmentId);
          }}
          onInstallPlugin={(open) => {
            clearDetails();
            setTab("plugins");
            setInstallingPlugin(open);
          }}
          onSelectMcp={(selection, targetEnvironmentId) => {
            clearDetails();
            setTab("mcp");
            setSelectedMcp(selection);
            narrowScope(targetEnvironmentId);
          }}
          onSelectSkill={(selection, targetEnvironmentId) => {
            clearDetails();
            setTab("skills");
            setSelectedSkill(selection);
            narrowScope(targetEnvironmentId);
          }}
          onTabChange={(next) => {
            clearDetails();
            setTab(next);
          }}
        />
      </SettingsScopeProvider>
    </div>
  );
}
