import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
  type RepositoryIdentity,
} from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { FideWorkspace, FideWorkspaceProject, FideWorkspaceProjectKind } from "./workspaceApi";

const CONTEXT_MENU_ITEM_PREFIX = "fide-workspace-project:";

export interface WorkspaceProjectLike {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
  readonly isScratch?: boolean | undefined;
}

export interface WorkspaceProjectGroupLike {
  readonly displayName: string;
  readonly isScratch?: boolean | undefined;
  readonly memberProjects: readonly WorkspaceProjectLike[];
}

export interface WorkspaceProjectDescriptor {
  readonly key: string;
  readonly kind: FideWorkspaceProjectKind;
  readonly localKey: string;
  readonly label: string;
}

export interface WorkspaceProjectGroupTarget {
  readonly key: string;
  readonly kind: FideWorkspaceProjectKind;
  readonly label: string;
  /** Every key that should match this group (canonical key plus each checkout's local key). */
  readonly matchKeys: ReadonlySet<string>;
}

export interface WorkspaceProjectRekeyPlan {
  readonly fromProjectKey: string;
  readonly toProjectKey: string;
  readonly toKind: "repository";
  readonly label: string;
}

export function localWorkspaceProjectKey(
  project: Pick<WorkspaceProjectLike, "environmentId" | "id">,
): string {
  return `${project.environmentId}:${project.id}`;
}

/**
 * Derives a stable, path-free key for associating a T3 project with Fide workspaces.
 * Uses T3's whole-repository canonical key when available, falling back to `environmentId:projectId`
 * for non-git folders. Returns `null` for scratch ("No project") records.
 */
export function deriveWorkspaceProjectDescriptor(
  project: WorkspaceProjectLike,
): WorkspaceProjectDescriptor | null {
  if (project.isScratch) return null;
  const localKey = localWorkspaceProjectKey(project);
  const canonicalKey = project.repositoryIdentity
    ? repositoryGroupingKeyOf(project.repositoryIdentity)
    : null;
  if (canonicalKey && !canonicalKey.includes("\0")) {
    const label =
      repositoryGroupingDisplayNameOf(project.repositoryIdentity!) ??
      project.repositoryIdentity!.name ??
      project.title;
    return {
      key: canonicalKey,
      kind: "repository",
      localKey,
      label: label.trim() || project.title,
    };
  }
  return {
    key: localKey,
    kind: "local",
    localKey,
    label: project.title,
  };
}

export function deriveWorkspaceProjectGroupTarget(
  group: WorkspaceProjectGroupLike,
): WorkspaceProjectGroupTarget | null {
  if (group.isScratch) return null;
  const descriptors = group.memberProjects
    .map((member) => deriveWorkspaceProjectDescriptor(member))
    .filter((desc): desc is WorkspaceProjectDescriptor => desc !== null);
  if (descriptors.length === 0) return null;
  const primary =
    descriptors.find((descriptor) => descriptor.kind === "repository") ?? descriptors[0]!;
  const matchKeys = new Set<string>([primary.key]);
  for (const descriptor of descriptors) {
    matchKeys.add(descriptor.key);
    matchKeys.add(descriptor.localKey);
  }
  return {
    key: primary.key,
    kind: primary.kind,
    label: primary.kind === "repository" ? primary.label : group.displayName || primary.label,
    matchKeys,
  };
}

export function workspaceIdsForGroup(
  group: WorkspaceProjectGroupLike,
  rows: readonly FideWorkspaceProject[],
): ReadonlySet<string> {
  const target = deriveWorkspaceProjectGroupTarget(group);
  const workspaceIds = new Set<string>();
  if (!target) return workspaceIds;
  for (const row of rows) {
    if (target.matchKeys.has(row.projectKey)) {
      workspaceIds.add(row.workspacePublicId);
    }
  }
  return workspaceIds;
}

/**
 * Finds local project associations whose project now has a canonical repository identity,
 * so the client can carry every workspace assignment over to the repository key.
 */
export function findWorkspaceProjectRekeys(
  projects: readonly WorkspaceProjectLike[],
  rows: readonly FideWorkspaceProject[],
): readonly WorkspaceProjectRekeyPlan[] {
  if (rows.length === 0) return [];
  const storedKeys = new Set(rows.map((row) => row.projectKey));
  const seen = new Set<string>();
  const plans: WorkspaceProjectRekeyPlan[] = [];
  for (const project of projects) {
    const descriptor = deriveWorkspaceProjectDescriptor(project);
    if (!descriptor || descriptor.kind !== "repository") continue;
    if (descriptor.localKey === descriptor.key) continue;
    if (!storedKeys.has(descriptor.localKey)) continue;
    const dedupeKey = `${descriptor.localKey}\0${descriptor.key}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    plans.push({
      fromProjectKey: descriptor.localKey,
      toProjectKey: descriptor.key,
      toKind: "repository",
      label: descriptor.label,
    });
  }
  return plans;
}

/** Guards in-flight `rekey` mutations per `(fromProjectKey, toProjectKey)` pair. */
export function createWorkspaceProjectRekeyTracker() {
  const inFlight = new Set<string>();
  return {
    tryStart(plan: Pick<WorkspaceProjectRekeyPlan, "fromProjectKey" | "toProjectKey">): boolean {
      const key = `${plan.fromProjectKey}\0${plan.toProjectKey}`;
      if (inFlight.has(key)) return false;
      inFlight.add(key);
      return true;
    },
    finish(plan: Pick<WorkspaceProjectRekeyPlan, "fromProjectKey" | "toProjectKey">): void {
      inFlight.delete(`${plan.fromProjectKey}\0${plan.toProjectKey}`);
    },
  };
}

export function buildWorkspaceProjectContextMenuItem(input: {
  readonly group: WorkspaceProjectGroupLike;
  readonly workspaces: readonly Pick<FideWorkspace, "publicId" | "name">[] | undefined;
  readonly rows: readonly FideWorkspaceProject[];
  readonly isAuthenticated: boolean;
}): ContextMenuItem | null {
  if (!input.isAuthenticated || !input.workspaces || input.workspaces.length === 0) return null;
  if (!deriveWorkspaceProjectGroupTarget(input.group)) return null;
  const assigned = workspaceIdsForGroup(input.group, input.rows);
  return {
    id: "fide-workspaces",
    label: "Workspaces",
    separatorBefore: true,
    children: input.workspaces.map((workspace) => ({
      id: `${CONTEXT_MENU_ITEM_PREFIX}${workspace.publicId}`,
      label: workspace.name,
      checked: assigned.has(workspace.publicId),
    })),
  };
}

export function parseWorkspaceProjectContextMenuAction(actionId: string | null): string | null {
  if (!actionId || !actionId.startsWith(CONTEXT_MENU_ITEM_PREFIX)) return null;
  const workspacePublicId = actionId.slice(CONTEXT_MENU_ITEM_PREFIX.length);
  return workspacePublicId.length > 0 ? workspacePublicId : null;
}
