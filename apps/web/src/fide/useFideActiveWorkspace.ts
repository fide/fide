import { useFideCloud } from "./FideCloudProvider";

import type { FideWorkspace } from "./workspaceApi";

export interface FideActiveWorkspace {
  /** Undefined until signed in to Fide and memberships have loaded. */
  readonly workspaces: readonly FideWorkspace[] | undefined;
  readonly workspace: FideWorkspace | null;
  readonly selectWorkspace: (publicId: string) => void;
  readonly createWorkspace: (name: string) => Promise<{ publicId: string; slug: string }>;
}

export function useFideActiveWorkspace(): FideActiveWorkspace {
  const { workspaces, workspace, selectWorkspace, createWorkspace } = useFideCloud();
  return { workspaces, workspace, selectWorkspace, createWorkspace };
}
