import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

const trimmedString = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

/** `clientProject` opens a project's detail view on Settings → Sharing & access. */
export function validateClientProjectSearch(raw: Record<string, unknown>): {
  clientProject?: string | undefined;
} {
  const clientProject = trimmedString(raw.clientProject);
  return clientProject === undefined ? {} : { clientProject };
}

export interface ClientProjectTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
}

interface ProjectLike {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly isScratch?: boolean | undefined;
}

/** Non-scratch projects of one environment, sorted by title. */
export function selectClientProjects(
  projects: ReadonlyArray<ProjectLike>,
  environmentId: EnvironmentId,
): ReadonlyArray<ClientProjectTarget> {
  return projects
    .filter((project) => project.isScratch !== true && project.environmentId === environmentId)
    .map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
      title: project.title,
    }))
    .toSorted((a, b) => a.title.localeCompare(b.title));
}

/** The project a `clientProject` search names. */
export function resolveClientProject(
  targets: ReadonlyArray<ClientProjectTarget>,
  clientProject: string,
): ClientProjectTarget | null {
  return targets.find((target) => target.projectId === clientProject) ?? null;
}
