import { lazy, useEffect, useLayoutEffect } from "react";
import type {
  AccountDialogReplacementProps,
  FrontendExtension,
  ProjectMenuContributor,
} from "~/extensions/types";
import { FideWorkspaceSelector } from "./FideAccountMenu";
import { FideManagementDialog } from "./FideManagementDialog";
import { FideProvider } from "./FideProvider";
import {
  FideAccountsTab,
  FideAppsTab,
  FideSkillsTab,
  FideToolsEligibility,
  FideToolsFilterScope,
  FideToolsMcpPanel,
  FideWorkspaceScopeHeader,
} from "./FideTools";
import { FideWorkspaceProjectRow } from "./FideWorkspaceProjectRow";
import { useFideWorkspaceProjects } from "./FideWorkspaceProjectsProvider";
import { SettingsAccountControls } from "./SettingsAccountControls";
import { connectionDetail, gatewayTabHash, skillDetail } from "./gateway/gatewayTabs";
import { useFide } from "./useFide";
import {
  buildWorkspaceProjectContextMenuItem,
  parseWorkspaceProjectContextMenuAction,
} from "./workspaceProjects";

const LazyFideApproval = lazy(() =>
  import("./FideApproval").then((module) => ({ default: module.FideApproval })),
);

function FideSidebarFooterWorkspaceSelector() {
  return <FideWorkspaceSelector fullWidth />;
}

function FideProjectMenuContributor({
  onRegister,
}: {
  readonly onRegister: (contributor: ProjectMenuContributor | null) => void;
}) {
  const { isAuthenticated, workspaces } = useFide();
  const { status, rows, toggleGroupWorkspace } = useFideWorkspaceProjects();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register live menu contributor for Sidebar click handlers
  useEffect(() => {
    onRegister({
      getItems: (group) => {
        const item = buildWorkspaceProjectContextMenuItem({
          group,
          workspaces,
          rows,
          isAuthenticated: isAuthenticated && status === "ready",
        });
        return item ? [item] : [];
      },
      onSelect: (group, actionId) => {
        const targetWorkspaceId = parseWorkspaceProjectContextMenuAction(actionId);
        if (targetWorkspaceId) {
          void toggleGroupWorkspace(group, targetWorkspaceId, { notifyOnError: true });
        }
      },
    });
    return () => {
      onRegister(null);
    };
  }, [isAuthenticated, workspaces, status, rows, toggleGroupWorkspace, onRegister]);
  return null;
}

function FideAccountDialog({
  open,
  initialPage,
  onClose,
  onReadyChange,
}: AccountDialogReplacementProps) {
  const { configured } = useFide();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report Fide account dialog readiness before paint
  useLayoutEffect(() => {
    onReadyChange(configured);
    return () => {
      onReadyChange(false);
    };
  }, [configured, onReadyChange]);
  if (!configured || !open) return null;
  return <FideManagementDialog open initialPage={initialPage} onClose={onClose} />;
}

export const fideExtension: FrontendExtension = {
  id: "fide",
  Provider: FideProvider,
  contribute: {
    sidebarFooter: [{ id: "workspace-selector", value: FideSidebarFooterWorkspaceSelector }],
    projectSettings: [{ id: "workspace-projects", value: FideWorkspaceProjectRow }],
    projectMenu: [{ id: "workspace-projects", value: FideProjectMenuContributor }],
    toolsWrapper: [{ id: "tools-filters", value: FideToolsFilterScope }],
    toolsTabs: [
      {
        id: "skills",
        label: "Skills",
        hashSegment: "skills",
        group: "primary",
        matchesHash: (hash) => hash === "skills" || skillDetail(hash) !== null,
        Eligibility: FideToolsEligibility,
        Component: FideSkillsTab,
      },
      {
        id: "apps",
        label: "Apps",
        hashSegment: gatewayTabHash("Apps"),
        group: "extension",
        Eligibility: FideToolsEligibility,
        Header: FideWorkspaceScopeHeader,
        Component: FideAppsTab,
      },
      {
        id: "accounts",
        label: "Accounts",
        hashSegment: gatewayTabHash("Accounts"),
        group: "extension",
        Eligibility: FideToolsEligibility,
        Header: FideWorkspaceScopeHeader,
        Component: FideAccountsTab,
      },
    ],
  },
  replace: {
    settingsAccount: SettingsAccountControls,
    accountDialog: FideAccountDialog,
    toolsMcpPanel: {
      Component: FideToolsMcpPanel,
      hashSegments: ["servers"],
      matchesHash: (hash) => connectionDetail(hash) !== null,
      Eligibility: FideToolsEligibility,
    },
    deviceApprovalPage: LazyFideApproval,
  },
};
