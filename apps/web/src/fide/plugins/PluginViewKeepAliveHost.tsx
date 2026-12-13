import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Suspense, lazy, useState } from "react";

import type { RightPanelSurface } from "~/rightPanelStore";

const PluginViewSurface = lazy(() => import("./PluginViewSurface"));

export const MAX_RETAINED_HIDDEN_PLUGIN_VIEWS = 4;

export type PluginViewSurfaceItem = Extract<RightPanelSurface, { kind: "plugin-view" }>;

/**
 * Picks which open plugin views stay mounted in the active thread: the active plugin view (if any)
 * plus up to `maxHidden` most-recently-active hidden views that have already been visited.
 */
export function selectRetainedPluginViews(
  surfaces: ReadonlyArray<RightPanelSurface>,
  activeSurfaceId: string | null,
  recentOrder: ReadonlyArray<string>,
  maxHidden = MAX_RETAINED_HIDDEN_PLUGIN_VIEWS,
): ReadonlyArray<PluginViewSurfaceItem> {
  const openById = new Map<string, PluginViewSurfaceItem>();
  for (const surface of surfaces) {
    if (surface.kind === "plugin-view") openById.set(surface.id, surface);
  }
  if (openById.size === 0) return [];

  const retained = new Set<string>();
  if (activeSurfaceId !== null && openById.has(activeSurfaceId)) {
    retained.add(activeSurfaceId);
  }
  let hiddenCount = 0;
  for (const id of recentOrder) {
    if (retained.has(id) || !openById.has(id)) continue;
    if (hiddenCount >= maxHidden) break;
    retained.add(id);
    hiddenCount += 1;
  }

  return surfaces.filter(
    (surface): surface is PluginViewSurfaceItem =>
      surface.kind === "plugin-view" && retained.has(surface.id),
  );
}

/** Updates most-recently-active order for open plugin views, bounded to the active view plus `maxHidden`. */
export function updateRecentPluginOrder(
  previous: ReadonlyArray<string>,
  surfaces: ReadonlyArray<RightPanelSurface>,
  activeSurfaceId: string | null,
  maxHidden = MAX_RETAINED_HIDDEN_PLUGIN_VIEWS,
): ReadonlyArray<string> {
  const openIds = new Set<string>(
    surfaces.filter((surface) => surface.kind === "plugin-view").map((surface) => surface.id),
  );
  const hidden = previous
    .filter((id) => openIds.has(id) && id !== activeSurfaceId)
    .slice(0, maxHidden);
  if (activeSurfaceId !== null && openIds.has(activeSurfaceId)) {
    return [activeSurfaceId, ...hidden];
  }
  return hidden;
}

export function PluginViewKeepAliveHost(props: {
  readonly threadRef: ScopedThreadRef;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly activeSurfaceId: string | null;
  readonly visible: boolean;
  readonly onSendAppMessage: (text: string) => Promise<void>;
}) {
  const threadKey = scopedThreadKey(props.threadRef);
  const [recentState, setRecentState] = useState<{
    readonly threadKey: string;
    readonly order: ReadonlyArray<string>;
  }>(() => ({
    threadKey,
    order: updateRecentPluginOrder([], props.surfaces, props.activeSurfaceId),
  }));

  const currentOrder = recentState.threadKey === threadKey ? recentState.order : [];
  const nextOrder = updateRecentPluginOrder(currentOrder, props.surfaces, props.activeSurfaceId);
  if (
    recentState.threadKey !== threadKey ||
    nextOrder.length !== currentOrder.length ||
    nextOrder.some((id, index) => id !== currentOrder[index])
  ) {
    setRecentState({ threadKey, order: nextOrder });
  }

  const mounted = selectRetainedPluginViews(props.surfaces, props.activeSurfaceId, nextOrder);
  if (mounted.length === 0) return null;

  return (
    <>
      {mounted.map((surface) => {
        const isActive = surface.id === props.activeSurfaceId;
        return (
          <div
            key={`${threadKey}:${surface.id}`}
            className={isActive ? "flex h-full min-h-0 flex-1 flex-col" : "hidden"}
          >
            <Suspense fallback={null}>
              <PluginViewSurface
                threadRef={props.threadRef}
                surface={surface}
                visible={props.visible && isActive}
                onSendAppMessage={props.onSendAppMessage}
              />
            </Suspense>
          </div>
        );
      })}
    </>
  );
}
