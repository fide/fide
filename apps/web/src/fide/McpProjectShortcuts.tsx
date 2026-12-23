import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Button } from "~/components/ui/button";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  selectProjectAxis,
  countProjectDisplayNames,
} from "~/components/settings/settingsScopeAxis";
import { projectMcpShortcuts } from "./projectMcpShortcuts";

/** All projects lists only environment servers, so this points to the ones it leaves out. */
export function McpProjectShortcuts({
  environmentId,
  settings,
  managed,
}: {
  environmentId: EnvironmentId;
  settings: ServerSettings | null;
  managed: ReadonlySet<string>;
}) {
  const { groups, selectScope } = useSettingsScope();
  const shortcuts = projectMcpShortcuts(groups, environmentId, settings, managed);
  if (!shortcuts.length) return null;
  const names = countProjectDisplayNames(shortcuts.map(({ group }) => group));
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 text-xs text-muted-foreground sm:px-4">
      <span className="me-1">Also in projects:</span>
      {shortcuts.map(({ group, count }) => {
        const label =
          (names.get(group.displayName) ?? 0) > 1 ? group.workspaceRoot : group.displayName;
        return (
          <Button
            key={group.projectKey}
            size="xs-pill"
            variant="outline"
            className="max-w-full"
            title={group.workspaceRoot}
            onClick={() =>
              selectScope(selectProjectAxis({ machine: environmentId }, group.projectKey))
            }
          >
            <ProjectFavicon
              project={group}
              className="size-3.5 shrink-0"
              defer={shortcuts.length > 6}
            />
            <span className="max-w-48 truncate" dir="auto">
              {label}
            </span>
            <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">
              {count}
            </span>
          </Button>
        );
      })}
    </div>
  );
}

export const mcpSectionLabels = {
  selectEnvironment: "Select an environment to manage its servers.",
  emptyProject: "No additional project servers",
  emptyEnvironment: "No additional environment servers",
  project: "Project servers",
  environment: "Environment servers",
  unsupported: "This environment does not support project settings.",
};
