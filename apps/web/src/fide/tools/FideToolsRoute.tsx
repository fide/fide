import type { EnvironmentId } from "@t3tools/contracts";
import { getRouteApi, useLocation } from "@tanstack/react-router";

import { FIDE_MCP_SERVERS_SEARCH_ID } from "../settingsNav";
import { ToolsSettings } from "./ToolsSettings";
import {
  CLEARED_TOOLS_DETAIL_SEARCH,
  type ToolsMcpSelection,
  type ToolsSkillSelection,
} from "./toolsSettings.logic";

const route = getRouteApi("/_chat/settings/tools");

/** Mounts Tools settings on `/settings/tools`, keeping its tab and detail views in the URL. */
export function FideToolsRoute() {
  const { tab, plugin, installPlugin, mcp, mcpScope, mcpMode, skill, skillPath } =
    route.useSearch();
  const navigate = route.useNavigate();
  // A settings search result links by hash, so it opens the tab it points at.
  const hash = useLocation({ select: (location) => location.hash });
  const resolvedTab =
    plugin !== undefined || installPlugin !== undefined
      ? "plugins"
      : mcp !== undefined
        ? "mcp"
        : skill !== undefined
          ? "skills"
          : (tab ??
            (hash === FIDE_MCP_SERVERS_SEARCH_ID
              ? "mcp"
              : hash === "tools-skills"
                ? "skills"
                : undefined));
  const selectedMcp: ToolsMcpSelection | undefined =
    mcp === undefined ? undefined : { server: mcp, scope: mcpScope, mode: mcpMode };
  const selectedSkill: ToolsSkillSelection | undefined =
    skill === undefined ? undefined : { name: skill, path: skillPath };
  return (
    <ToolsSettings
      {...(resolvedTab === undefined ? {} : { tab: resolvedTab })}
      selectedPlugin={plugin}
      installingPlugin={installPlugin === "1"}
      selectedMcp={selectedMcp}
      selectedSkill={selectedSkill}
      onSelectPlugin={(name, environmentId?: EnvironmentId | null) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            ...CLEARED_TOOLS_DETAIL_SEARCH,
            tab: undefined,
            plugin: name,
            ...narrowedScope(prev.machine, environmentId),
          }),
          resetScroll: true,
        })
      }
      onInstallPlugin={(open) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            ...CLEARED_TOOLS_DETAIL_SEARCH,
            tab: undefined,
            installPlugin: open ? "1" : undefined,
          }),
          resetScroll: true,
        })
      }
      onSelectMcp={(selection, environmentId) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            ...CLEARED_TOOLS_DETAIL_SEARCH,
            tab: "mcp",
            mcp: selection?.server,
            mcpScope: selection?.scope,
            mcpMode: selection?.mode,
            ...narrowedScope(prev.machine, environmentId),
          }),
          resetScroll: true,
        })
      }
      onSelectSkill={(selection, environmentId) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            ...CLEARED_TOOLS_DETAIL_SEARCH,
            tab: "skills",
            skill: selection?.name,
            skillPath: selection?.path,
            ...narrowedScope(prev.machine, environmentId),
          }),
          resetScroll: true,
        })
      }
      onTabChange={(next) =>
        void navigate({
          // The settings route keeps the scope; Plugins is the default tab.
          search: (prev) => ({
            ...prev,
            ...CLEARED_TOOLS_DETAIL_SEARCH,
            tab: next === "plugins" ? undefined : next,
          }),
          replace: true,
          resetScroll: false,
        })
      }
    />
  );
}

/**
 * Scope params for a detail opened on one environment: `machine` narrows to it, and a checkout
 * picked on another environment no longer applies. `null` widens back to every environment.
 */
function narrowedScope(
  machine: string | undefined,
  environmentId: EnvironmentId | null | undefined,
): { machine?: string | undefined; checkout?: undefined } {
  if (environmentId === undefined) return {};
  if (environmentId === null) return { machine: undefined, checkout: undefined };
  return machine === environmentId
    ? { machine: environmentId }
    : { machine: environmentId, checkout: undefined };
}
