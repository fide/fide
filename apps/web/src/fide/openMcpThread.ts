import { resolveLinkedThreadOpen } from "@t3tools/client-runtime/linked-thread";
import { McpAppHostRefusal } from "@t3tools/client-runtime/mcp-apps";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { useNavigate } from "@tanstack/react-router";

import { openLinkedThreadRead } from "~/lib/sideChatPane";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readEnvironment } from "~/state/environments";
import { offersLinkedEnvironmentsAtom, peerLinkEnvironment } from "~/state/peerLinks";

// Only consult the source's links on a cross-environment click without a direct connection.
export async function openMcpThreadViaLink(
  panelRef: ScopedThreadRef,
  target: ScopedThreadRef,
  navigate: ReturnType<typeof useNavigate>,
) {
  const viaEnvironmentId = panelRef.environmentId;
  const { environmentId } = target;
  if (viaEnvironmentId === environmentId) return false;
  const own = readEnvironment(environmentId);
  const connected = own?.connection.phase === "connected";
  let label: string | undefined;
  if (!connected && appAtomRegistry.get(offersLinkedEnvironmentsAtom(viaEnvironmentId))) {
    const names = await executeAtomQuery(
      appAtomRegistry,
      peerLinkEnvironment.names({ environmentId: viaEnvironmentId, input: {} }),
      { refresh: true },
    );
    if (names._tag !== "Success")
      throw new McpAppHostRefusal({ message: "Could not check linked environments." });
    label = names.value.links.find((link) => link.environmentId === environmentId)?.label;
  }
  const route = resolveLinkedThreadOpen({
    environmentId,
    viaEnvironmentId,
    own: own ? { connected } : undefined,
    linked: label !== undefined,
  });
  if (route === "direct") return false;
  if (route === "unavailable" || label === undefined) {
    throw new McpAppHostRefusal({ message: "This thread's environment is unavailable." });
  }
  openLinkedThreadRead({
    panelRef,
    target: { ...target, viaEnvironmentId, label: own?.label ?? label, title: null },
    intent: "primary",
    navigate,
  });
  return true;
}
