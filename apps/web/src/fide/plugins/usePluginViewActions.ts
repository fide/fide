import { Plug } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  type ScopedThreadRef,
  type ProjectId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useRightPanelStore } from "~/rightPanelStore";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironmentScope } from "~/state/session";
import { pluginLists } from "./pluginCommands";

export function usePluginViewActions(ref: ScopedThreadRef | null, projectId: ProjectId | null) {
  const id = ref?.environmentId ?? null;
  const threadRead = useEnvironmentScope(id, AuthOrchestrationReadScope);
  const fileRead = useEnvironmentScope(id, AuthFilesystemReadScope);
  const canManage = useEnvironmentScope(id, AuthProvidersManageScope);
  const canList = useEnvironmentScope(id, AuthSettingsWriteScope);
  const [result] = useAtomValue(
    pluginLists(
      environmentIdsKey(id && threadRead && fileRead && canManage && canList ? [id] : []),
    ),
  );
  if (!ref || !projectId || !result || !AsyncResult.isSuccess(result)) return [];
  return result.value.plugins.flatMap((plugin) =>
    plugin.enabledProjectIds.includes(projectId) && plugin.definition.status === "ok"
      ? (plugin.definition.views ?? []).map((view) => ({
          kind: "action" as const,
          value: `action:plugin-view:${plugin.name}:${view.id}`,
          title: view.title,
          description: plugin.name,
          searchTerms: ["plugin", plugin.name, view.title],
          run: async () =>
            useRightPanelStore.getState().openPluginView(ref, plugin.name, view.id, view.title),
        }))
      : [],
  );
}

export function usePluginSurfaceActions(ref: ScopedThreadRef | null, projectId: ProjectId | null) {
  return usePluginViewActions(ref, projectId).map((item) => ({
    label: item.value,
    viewTitle: item.title,
    plugin: item.description,
    icon: Plug,
    available: true as const,
    shortcut: "",
    onClick: item.run,
  }));
}
