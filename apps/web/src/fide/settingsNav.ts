import {
  Building2Icon,
  CircleUserIcon,
  CloudIcon,
  NetworkIcon,
  UsersIcon,
} from "lucide-react";
import { msg } from "gt-react";
import type { ComponentType } from "react";

import type {
  SettingsNavGroup,
  SettingsPath,
  SettingsSearchItem,
  SettingsSearchScope,
} from "../components/settings/settingsSearch";

// Fide's settings pages, kept here so `settingsSearch.ts` and `SettingsSidebarNav.tsx` only splice
// them into upstream's lists.

export type FideSettingsPath =
  | "/settings/client-api"
  | "/settings/workspace"
  | "/settings/members"
  | "/settings/hosting"
  | "/settings/account";

export const FIDE_SETTINGS_SECTION_LABELS: Readonly<Record<FideSettingsPath, string>> = {
  "/settings/client-api": "Client API",
  "/settings/workspace": "Details",
  "/settings/members": "Members",
  "/settings/hosting": "Hosting",
  "/settings/account": "Account",
};

export const FIDE_SETTINGS_SECTION_ICONS: Readonly<
  Record<FideSettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/client-api": NetworkIcon,
  "/settings/workspace": Building2Icon,
  "/settings/members": UsersIcon,
  "/settings/hosting": CloudIcon,
  "/settings/account": CircleUserIcon,
};

export const FIDE_SETTINGS_CATEGORY_SCOPES: Readonly<
  Record<FideSettingsPath, SettingsSearchScope | null>
> = {
  "/settings/client-api": "environment",
  "/settings/workspace": null,
  "/settings/members": null,
  "/settings/hosting": null,
  "/settings/account": null,
};

export const FIDE_MCP_SERVERS_SEARCH_ID = "tools-mcp-servers";

export const FIDE_SETTINGS_SEARCH_ITEMS = [
  {
    id: "tools-skills",
    title: msg("Skills"),
    to: "/settings/tools",
    scope: "project-defaults",
    searchTerms: [
      msg(
        "agent skills SKILL.md disable enable hide turn off slash commands .agents claude codex opencode",
      ),
    ],
  },
  {
    id: "tools-plugins",
    title: msg("Plugins"),
    to: "/settings/tools",
    searchTerms: [msg("extensions skills tools folder")],
  },
  {
    id: "client-api",
    title: "Client API",
    to: "/settings/client-api",
    searchTerms: ["client sdk api key cors origin endpoint outside app external custom client"],
  },
  {
    id: "workspace-details",
    title: "Workspace settings",
    to: "/settings/workspace",
    searchTerms: ["workspace name slug url image logo"],
    fideCloudOnly: true,
  },
  {
    id: "create-workspace",
    title: "Create workspace",
    to: "/settings/workspace",
    searchTerms: ["new workspace organization team"],
    fideCloudOnly: true,
  },
  {
    id: "workspace-members",
    title: "Workspace members",
    to: "/settings/members",
    searchTerms: ["invite people team roles links leave remove"],
    fideCloudOnly: true,
  },
  {
    id: "sandbox-hosting",
    title: "Sandbox hosting",
    to: "/settings/hosting",
    searchTerms: ["hosting e2b sprites fly.io api key billing provider"],
    fideCloudOnly: true,
  },
  {
    id: "sandbox-defaults",
    title: "Default sandbox pause time",
    to: "/settings/hosting",
    searchTerms: ["auto pause timeout minutes sandbox defaults"],
    fideCloudOnly: true,
  },
  {
    id: "account-profile",
    title: "Fide account",
    to: "/settings/account",
    searchTerms: ["profile email name sign out session"],
    fideCloudOnly: true,
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

const FIDE_WORKSPACE_GROUP: SettingsNavGroup = {
  heading: "Workspace",
  paths: ["/settings/workspace", "/settings/members", "/settings/hosting"],
};

/**
 * Adds Fide's pages to upstream's sidebar groups: Plugins and A2A after Tools (under Agents), Account
 * before Maintenance, and a Workspace group above the group holding Maintenance. The pages that
 * need a Fide Cloud sign-in appear only when `hasFideCloudSignedIn` is true.
 */
export function withFideSettingsNavGroups(
  groups: ReadonlyArray<SettingsNavGroup>,
  hasFideCloudSignedIn: boolean,
): ReadonlyArray<SettingsNavGroup> {
  const extend = (group: SettingsNavGroup): SettingsNavGroup => ({
    ...group,
    paths: group.paths.flatMap((path): ReadonlyArray<SettingsPath> => {
      if (path === "/settings/tools") return [path, "/settings/client-api"];
      if (path === "/settings/maintenance" && hasFideCloudSignedIn) {
        return ["/settings/account", path];
      }
      return [path];
    }),
  });
  return groups.flatMap((group) => {
    const extended = extend(group);
    return hasFideCloudSignedIn && group.paths.includes("/settings/maintenance")
      ? [FIDE_WORKSPACE_GROUP, extended]
      : [extended];
  });
}
