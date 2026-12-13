import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export type ImportSource = "t3" | "agents" | "choose";

export function folderReviewSource(t3: boolean, agents: boolean): ImportSource {
  if (t3 === agents) return "choose";
  return t3 ? "t3" : "agents";
}

export interface ImportRequest {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string;
  readonly source: ImportSource;
  readonly welcome?: boolean;
  readonly allowCustomT3Home?: boolean;
  readonly allowEnvironmentSwitch?: boolean;
}

export function canSwitchImportEnvironment(
  request: Pick<ImportRequest, "allowEnvironmentSwitch" | "workspaceRoot" | "welcome">,
  selectedEnvironmentId: EnvironmentId,
  importableEnvironmentIds: ReadonlyArray<EnvironmentId>,
): boolean {
  if (!request.allowEnvironmentSwitch || request.workspaceRoot || request.welcome) return false;
  return importableEnvironmentIds.some((id) => id !== selectedEnvironmentId);
}

export const importRequest = Atom.make<ImportRequest | null>(null);

export function openFideImport(request: ImportRequest) {
  if (appAtomRegistry.get(importRequest)) return false;
  appAtomRegistry.set(importRequest, request);
  return true;
}

export function closeFideImport() {
  appAtomRegistry.set(importRequest, null);
}

export function matchesImportFolder(path: string, root: string | undefined) {
  return (
    root === undefined ||
    (root.length > 0 &&
      normalizeProjectPathForComparison(path) === normalizeProjectPathForComparison(root))
  );
}
