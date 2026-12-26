import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ExtensionToolsTab, FrontendExtension } from "./types";

const EXTENSION_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const HASH_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const MENU_ACTION_PREFIX = "ext:";

export function qualifyContributionId(extensionId: string, localId: string): string {
  return `${extensionId}.${localId}`;
}

export function firstHashSegment(hash: string): string {
  const normalized = hash.startsWith("#") ? hash.slice(1) : hash;
  const slashIndex = normalized.indexOf("/");
  return slashIndex === -1 ? normalized : normalized.slice(0, slashIndex);
}

export function matchesToolsTabHash(tab: ExtensionToolsTab, hash: string): boolean {
  if (!hash) return false;
  if (firstHashSegment(hash) !== tab.hashSegment) return false;
  return tab.matchesHash ? tab.matchesHash(hash) : hash === tab.hashSegment;
}

/**
 * Validates the complete compiled-in extension registry regardless of current runtime visibility.
 * Rejects duplicate extension IDs, duplicate qualified contribution IDs, competing exclusive
 * replacements, and ambiguous Tools hash prefixes.
 */
export function validateExtensions(extensions: readonly FrontendExtension[]): void {
  const seenExtensionIds = new Set<string>();
  const seenContributions = new Map<string, string>();
  const replacementOwners = new Map<string, string>();
  const hashSegmentOwners = new Map<string, string>();

  const claimContribution = (surface: string, extensionId: string, localId: string) => {
    if (!EXTENSION_ID_PATTERN.test(localId)) {
      throw new Error(
        `Invalid contribution id "${localId}" on ${surface} in extension "${extensionId}".`,
      );
    }
    const qualified = qualifyContributionId(extensionId, localId);
    const key = `${surface}:${qualified}`;
    const existing = seenContributions.get(key);
    if (existing) {
      throw new Error(
        `Extension conflict: ${surface} contribution "${qualified}" is registered twice by "${existing}" and "${extensionId}".`,
      );
    }
    seenContributions.set(key, extensionId);
  };

  const claimReplacement = (surface: string, extensionId: string) => {
    const existing = replacementOwners.get(surface);
    if (existing) {
      throw new Error(
        `Extension conflict: replace.${surface} has multiple owners: "${existing}" and "${extensionId}". Only one replacement is permitted.`,
      );
    }
    replacementOwners.set(surface, extensionId);
  };

  const claimHashSegment = (segment: string, owner: string) => {
    if (!HASH_SEGMENT_PATTERN.test(segment)) {
      throw new Error(
        `Invalid Tools hash segment "${segment}" declared by "${owner}". Expected a single lowercase segment.`,
      );
    }
    const existing = hashSegmentOwners.get(segment);
    if (existing) {
      throw new Error(
        `Extension conflict: Settings → Tools hash segment "${segment}" is claimed by both "${existing}" and "${owner}".`,
      );
    }
    hashSegmentOwners.set(segment, owner);
  };

  for (const extension of extensions) {
    if (!EXTENSION_ID_PATTERN.test(extension.id)) {
      throw new Error(
        `Invalid extension id "${extension.id}". Expected lowercase alphanumeric segments separated by hyphens.`,
      );
    }
    if (seenExtensionIds.has(extension.id)) {
      throw new Error(`Extension conflict: duplicate extension id "${extension.id}".`);
    }
    seenExtensionIds.add(extension.id);

    for (const item of extension.contribute?.sidebarFooter ?? []) {
      claimContribution("sidebarFooter", extension.id, item.id);
    }
    for (const item of extension.contribute?.projectSettings ?? []) {
      claimContribution("projectSettings", extension.id, item.id);
    }
    for (const item of extension.contribute?.projectMenu ?? []) {
      claimContribution("projectMenu", extension.id, item.id);
    }
    for (const item of extension.contribute?.toolsWrapper ?? []) {
      claimContribution("toolsWrapper", extension.id, item.id);
    }
    for (const tab of extension.contribute?.toolsTabs ?? []) {
      claimContribution("toolsTabs", extension.id, tab.id);
      claimHashSegment(tab.hashSegment, qualifyContributionId(extension.id, tab.id));
    }

    if (extension.replace?.settingsAccount) {
      claimReplacement("settingsAccount", extension.id);
    }
    if (extension.replace?.accountDialog) {
      claimReplacement("accountDialog", extension.id);
    }
    if (extension.replace?.deviceApprovalPage) {
      claimReplacement("deviceApprovalPage", extension.id);
    }
    if (extension.replace?.toolsMcpPanel) {
      claimReplacement("toolsMcpPanel", extension.id);
      for (const segment of extension.replace.toolsMcpPanel.hashSegments ?? []) {
        claimHashSegment(segment, `${extension.id}.replace.toolsMcpPanel`);
      }
    }
  }
}

/** Prefixes every menu item ID (including nested submenu children) with the owning extension ID. */
export function qualifyMenuItems(
  extensionId: string,
  items: readonly ContextMenuItem[],
): ContextMenuItem[] {
  const prefix = `${MENU_ACTION_PREFIX}${extensionId}:`;
  return items.map((item) => ({
    ...item,
    id: `${prefix}${item.id}`,
    ...(item.children ? { children: qualifyMenuItems(extensionId, item.children) } : {}),
  }));
}

export function parseQualifiedMenuAction(
  actionId: string | null,
): { readonly extensionId: string; readonly localId: string } | null {
  if (!actionId || !actionId.startsWith(MENU_ACTION_PREFIX)) return null;
  const rest = actionId.slice(MENU_ACTION_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep === rest.length - 1) return null;
  return {
    extensionId: rest.slice(0, sep),
    localId: rest.slice(sep + 1),
  };
}

/**
 * Preserves only valid Settings → Tools tab or MCP-detail fragments when T3 settings scope changes.
 * One-time settings search targets (e.g. `#mcp-servers`) and hashes on other pages clear to `""`.
 */
export function resolveToolsScopeHash(
  location: { readonly pathname: string; readonly hash: string },
  extensions: readonly FrontendExtension[],
): string {
  if (location.pathname !== "/settings/tools" || !location.hash) return "";
  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : location.hash;
  if (!hash) return "";

  for (const extension of extensions) {
    const mcpPanel = extension.replace?.toolsMcpPanel;
    if (mcpPanel?.matchesHash) {
      const segments = mcpPanel.hashSegments;
      if ((!segments || segments.includes(firstHashSegment(hash))) && mcpPanel.matchesHash(hash)) {
        return hash;
      }
    }
    for (const tab of extension.contribute?.toolsTabs ?? []) {
      if (matchesToolsTabHash(tab, hash)) {
        return hash;
      }
    }
  }
  return "";
}
