import type { EnvironmentId } from "@t3tools/contracts";
import { getRouteApi, useLocation } from "@tanstack/react-router";

import { FIDE_MCP_SERVERS_SEARCH_ID } from "../settingsNav";
import { ToolsSettings } from "./ToolsSettings";

const route = getRouteApi("/_chat/settings/tools");

/** Mounts Tools settings on `/settings/tools`, keeping its tab and plugin selection in the URL. */
export function FideToolsRoute() {
  const { tab, plugin } = route.useSearch();
  const navigate = route.useNavigate();
  // A settings search result links by hash, so it opens the tab it points at.
  const hash = useLocation({ select: (location) => location.hash });
  const resolvedTab =
    plugin !== undefined
      ? "plugins"
      : (tab ??
        (hash === FIDE_MCP_SERVERS_SEARCH_ID
          ? "mcp"
          : hash === "tools-skills"
            ? "skills"
            : undefined));
  return (
    <ToolsSettings
      {...(resolvedTab === undefined ? {} : { tab: resolvedTab })}
      selectedPlugin={plugin}
      onSelectPlugin={(name, environmentId?: EnvironmentId | null) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            tab: undefined,
            plugin: name,
            ...(environmentId === undefined
              ? {}
              : environmentId === null
                ? { machine: undefined, checkout: undefined }
                : prev.machine === environmentId
                  ? { machine: environmentId }
                  : { machine: environmentId, checkout: undefined }),
          }),
          resetScroll: true,
        })
      }
      onTabChange={(next) =>
        void navigate({
          // The settings route keeps the scope; Plugins is the default tab.
          search: (prev) => ({
            ...prev,
            plugin: undefined,
            tab: next === "plugins" ? undefined : next,
          }),
          replace: true,
          resetScroll: false,
        })
      }
    />
  );
}
