import { RegistryContext } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useContext } from "react";

import { toastManager } from "~/components/ui/toast";
import {
  composerTargetKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore, type RightPanelSurface } from "~/rightPanelStore";
import { useAtomCommand } from "~/state/use-atom-command";

import { buildEditPluginViewPrompt } from "./askAgentPrompts";
import {
  failureMessage,
  grantPluginEditAccessCommand,
  pluginCommandOptions,
  pluginList,
} from "./pluginCommands";

export type PluginViewRightPanelSurface = Extract<RightPanelSurface, { kind: "plugin-view" }>;

export interface PluginSurfaceTabActions {
  readonly onReload: (surface: PluginViewRightPanelSurface) => void;
  readonly onToggleAutoReload: (surface: PluginViewRightPanelSurface) => void;
  readonly onEditWithAgent: (surface: PluginViewRightPanelSurface) => Promise<void>;
  readonly onShowFiles: (surface: PluginViewRightPanelSurface) => void;
}

export function usePluginSurfaceTabActions(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly onShowTools?: (() => void) | undefined;
}): PluginSurfaceTabActions {
  const { threadRef, composerDraftTarget, onShowTools } = input;
  const registry = useContext(RegistryContext);
  const grantEditAccess = useAtomCommand(grantPluginEditAccessCommand, pluginCommandOptions);

  const onReload = useStableCallback((surface: PluginViewRightPanelSurface) => {
    if (!threadRef) return;
    useRightPanelStore.getState().reloadPluginView(threadRef, surface.id);
  });

  const onToggleAutoReload = useStableCallback((surface: PluginViewRightPanelSurface) => {
    if (!threadRef) return;
    useRightPanelStore
      .getState()
      .setPluginViewAutoReload(threadRef, surface.id, surface.autoReload !== true);
  });

  const onEditWithAgent = useStableCallback(async (surface: PluginViewRightPanelSurface) => {
    if (!threadRef) return;
    const outcome = await grantEditAccess({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, plugin: surface.plugin },
    });
    if (outcome._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: `Could not prepare ${surface.plugin} for editing`,
        description: failureMessage(outcome),
      });
      return;
    }

    useRightPanelStore.getState().setPluginViewAutoReload(threadRef, surface.id, true);

    const listResult = registry.get(
      pluginList({ environmentId: threadRef.environmentId, input: {} }),
    );
    const pluginEntry = AsyncResult.isSuccess(listResult)
      ? listResult.value.plugins.find((entry) => entry.name === surface.plugin)
      : undefined;
    const view =
      pluginEntry?.definition.status === "ok"
        ? pluginEntry.definition.views?.find((candidate) => candidate.id === surface.viewId)
        : undefined;
    const entry = view && "entry" in view.source ? view.source.entry : undefined;

    const prompt = buildEditPluginViewPrompt({
      pluginName: surface.plugin,
      viewTitle: surface.title,
      root: outcome.value.root,
      entry,
      localFolder: outcome.value.localFolder,
    });
    const draftStore = useComposerDraftStore.getState();
    const existing = draftStore.draftsByThreadKey[composerTargetKey(composerDraftTarget)]?.prompt ?? "";
    const nextPrompt = existing.trim().length > 0 ? `${prompt}\n${existing}` : `${prompt} `;
    draftStore.setPrompt(composerDraftTarget, nextPrompt);
  });

  const onShowFiles = useStableCallback((_surface: PluginViewRightPanelSurface) => {
    onShowTools?.();
  });

  return { onReload, onToggleAutoReload, onEditWithAgent, onShowFiles };
}
