import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface } from "~/rightPanelStore";

import {
  selectRetainedPluginViews,
  updateRecentPluginOrder,
} from "./PluginViewKeepAliveHost";
import { createPluginViewHtmlCache } from "./pluginViewHtmlCache";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

const pluginSurface = (plugin: string, viewId: string): RightPanelSurface => ({
  id: `plugin-view:${plugin}:${viewId}`,
  kind: "plugin-view",
  plugin,
  viewId,
  title: `${plugin}/${viewId}`,
});

describe("pluginViewHtmlCache", () => {
  it("evicts least-recently-used entries when exceeding maxEntries or maxTotalBytes", () => {
    const cache = createPluginViewHtmlCache({ maxEntries: 2, maxTotalBytes: 200 });
    const k1 = { environmentId: envA, plugin: "dice", viewId: "v1" };
    const k2 = { environmentId: envA, plugin: "dice", viewId: "v2" };
    const k3 = { environmentId: envA, plugin: "dice", viewId: "v3" };

    cache.set(k1, "h1", "<p>1</p>");
    cache.set(k2, "h2", "<p>2</p>");
    // Touch k1 so k2 becomes least-recently-used.
    expect(cache.get(k1)).toEqual({ contentHash: "h1", html: "<p>1</p>" });

    cache.set(k3, "h3", "<p>3</p>");
    expect(cache.get(k2)).toBeNull();
    expect(cache.get(k1)?.contentHash).toBe("h1");
    expect(cache.get(k3)?.contentHash).toBe("h3");

    // Invalidate all views for one plugin on envA without affecting envB.
    const kOtherEnv = { environmentId: envB, plugin: "dice", viewId: "v1" };
    cache.set(kOtherEnv, "hb", "<p>b</p>");
    cache.invalidatePlugin(envA, "dice");
    expect(cache.get(k1)).toBeNull();
    expect(cache.get(k3)).toBeNull();
    expect(cache.get(kOtherEnv)).toEqual({ contentHash: "hb", html: "<p>b</p>" });
  });
});

describe("PluginViewKeepAliveHost retention", () => {
  it("keeps visited hidden views up to the cap and drops closed tabs immediately", () => {
    const s1 = pluginSurface("p1", "v1");
    const s2 = pluginSurface("p2", "v2");
    const s3 = pluginSurface("p3", "v3");
    const s4 = pluginSurface("p4", "v4");
    const surfaces: RightPanelSurface[] = [{ id: "diff", kind: "diff" }, s1, s2, s3, s4];

    let order = updateRecentPluginOrder([], surfaces, s1.id, 2);
    order = updateRecentPluginOrder(order, surfaces, s2.id, 2);
    order = updateRecentPluginOrder(order, surfaces, s3.id, 2);

    // Switch to Diff; with maxHidden=2, s3 and s2 stay mounted while s1 is evicted and s4 was never visited.
    order = updateRecentPluginOrder(order, surfaces, "diff", 2);
    expect(selectRetainedPluginViews(surfaces, "diff", order, 2).map((s) => s.id)).toEqual([
      s2.id,
      s3.id,
    ]);

    // Closing s3 immediately removes it from retained views without remounting evicted s1.
    const remaining = surfaces.filter((s) => s.id !== s3.id);
    order = updateRecentPluginOrder(order, remaining, "diff", 2);
    expect(selectRetainedPluginViews(remaining, "diff", order, 2).map((s) => s.id)).toEqual([
      s2.id,
    ]);
  });
});
