import type { ContextMenuItem, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { Plug } from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import { MenuItem } from "~/components/ui/menu";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import type { RightPanelSurface } from "~/rightPanelStore";

import { PluginViewKeepAliveHost } from "./PluginViewKeepAliveHost";
import { usePluginSurfaceTabActions } from "./usePluginSurfaceTabActions";
import { usePluginSurfaceActions } from "./usePluginViewActions";

export type FidePluginTabContextMenuAction =
  | "reload-plugin-view"
  | "toggle-plugin-auto-reload"
  | "edit-plugin-with-agent"
  | "show-plugin-files";

export interface FideToolsSurfaceAction {
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly shortcut: string;
  readonly available: boolean;
  readonly disabledReason: string;
  readonly onClick: () => void;
}

export interface FidePluginViewSurfaceAction {
  readonly label: string;
  readonly viewTitle: string;
  readonly plugin: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly available: true;
  readonly shortcut: string;
  readonly onClick: () => Promise<void>;
}

export type FideRightPanelSurfaceAction = FideToolsSurfaceAction | FidePluginViewSurfaceAction;

export interface FideRightPanelPlugins {
  readonly emptyStateActions: ReadonlyArray<FideRightPanelSurfaceAction>;
  readonly addMenuActions: ReadonlyArray<FideRightPanelSurfaceAction>;
  readonly getTabContextMenuItems: (
    surface: RightPanelSurface,
  ) => ReadonlyArray<ContextMenuItem<FidePluginTabContextMenuAction>>;
  readonly handleTabContextMenuAction: (
    action: FidePluginTabContextMenuAction,
    surface: RightPanelSurface,
  ) => void;
  readonly keepAlive: {
    readonly threadRef: ScopedThreadRef;
    readonly surfaces: ReadonlyArray<RightPanelSurface>;
    readonly activeSurfaceId: string | null;
    readonly visible: boolean;
    readonly hideDefaultContent: boolean;
    readonly onSendAppMessage: (text: string) => Promise<void>;
  } | null;
}

const FIDE_PLUGIN_TAB_CONTEXT_MENU_ACTIONS = new Set<string>([
  "reload-plugin-view",
  "toggle-plugin-auto-reload",
  "edit-plugin-with-agent",
  "show-plugin-files",
]);

export function isFidePluginTabContextMenuAction(
  action: string | null,
): action is FidePluginTabContextMenuAction {
  return action !== null && FIDE_PLUGIN_TAB_CONTEXT_MENU_ACTIONS.has(action);
}

export function useFideRightPanelPlugins(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly fideServer: boolean;
  readonly isServerThread: boolean;
  readonly projectId: ProjectId | null;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly onAddTools: () => void;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurface: RightPanelSurface | null;
  readonly visible: boolean;
  readonly onSendAppMessage: (text: string) => Promise<void>;
}): FideRightPanelPlugins {
  const pluginThreadRef = input.isServerThread && input.fideServer ? input.threadRef : null;
  const pluginSurfaces = usePluginSurfaceActions(pluginThreadRef, input.projectId);
  const tabActions = usePluginSurfaceTabActions({
    threadRef: pluginThreadRef,
    composerDraftTarget: input.composerDraftTarget,
    onShowTools: input.onAddTools,
  });

  const toolsAvailable = input.threadRef !== null;
  const emptyStateActions: ReadonlyArray<FideRightPanelSurfaceAction> = [
    {
      label: "Tools",
      icon: Plug,
      shortcut: "O",
      available: toolsAvailable,
      disabledReason: "Available from a thread.",
      onClick: input.onAddTools,
    },
    ...pluginSurfaces,
  ];
  const addMenuActions: ReadonlyArray<FideRightPanelSurfaceAction> = [
    {
      label: "Tools",
      icon: Plug,
      shortcut: "O",
      available: toolsAvailable,
      disabledReason: "Tools are only available from a thread.",
      onClick: input.onAddTools,
    },
    ...pluginSurfaces,
  ];

  const getTabContextMenuItems = (
    surface: RightPanelSurface,
  ): ReadonlyArray<ContextMenuItem<FidePluginTabContextMenuAction>> => {
    if (surface.kind !== "plugin-view") return [];
    return [
      { id: "reload-plugin-view", label: "Reload" },
      {
        id: "toggle-plugin-auto-reload",
        label: surface.autoReload ? "Disable auto-reload on rebuild" : "Auto-reload on rebuild",
      },
      { id: "edit-plugin-with-agent", label: "Edit with agent" },
      { id: "show-plugin-files", label: "Show plugin files" },
    ];
  };

  const handleTabContextMenuAction = (
    action: FidePluginTabContextMenuAction,
    surface: RightPanelSurface,
  ) => {
    if (surface.kind !== "plugin-view") return;
    switch (action) {
      case "reload-plugin-view":
        tabActions.onReload(surface);
        break;
      case "toggle-plugin-auto-reload":
        tabActions.onToggleAutoReload(surface);
        break;
      case "edit-plugin-with-agent":
        void tabActions.onEditWithAgent(surface);
        break;
      case "show-plugin-files":
        tabActions.onShowFiles(surface);
        break;
    }
  };

  const keepAlive = input.threadRef
    ? {
        threadRef: input.threadRef,
        surfaces: input.surfaces,
        activeSurfaceId: input.activeSurface?.id ?? null,
        visible: input.visible,
        hideDefaultContent: input.activeSurface?.kind === "plugin-view",
        onSendAppMessage: input.onSendAppMessage,
      }
    : null;

  return {
    emptyStateActions,
    addMenuActions,
    getTabContextMenuItems,
    handleTabContextMenuAction,
    keepAlive,
  };
}

export function FideSurfaceIcon() {
  return <Plug className="size-3 shrink-0" />;
}

export function FidePluginAddMenuItem(props: { readonly action: FidePluginViewSurfaceAction }) {
  const Icon = props.action.icon;
  return (
    <MenuItem onClick={props.action.onClick}>
      <Icon />
      <span className="min-w-0 truncate">{props.action.viewTitle}</span>
      <span className="ms-auto max-w-24 truncate text-xs text-muted-foreground">
        {props.action.plugin}
      </span>
    </MenuItem>
  );
}

export function FideRightPanelContent(props: {
  readonly fidePlugins?: FideRightPanelPlugins | undefined;
  readonly children: ReactNode;
}) {
  const keepAlive = props.fidePlugins?.keepAlive;
  if (!keepAlive) return props.children;
  return (
    <>
      <PluginViewKeepAliveHost
        threadRef={keepAlive.threadRef}
        surfaces={keepAlive.surfaces}
        activeSurfaceId={keepAlive.activeSurfaceId}
        visible={keepAlive.visible}
        onSendAppMessage={keepAlive.onSendAppMessage}
      />
      {keepAlive.hideDefaultContent ? null : props.children}
    </>
  );
}
