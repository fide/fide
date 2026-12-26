import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { describe, expect, it } from "vite-plus/test";
import type { FideWorkspaceProject } from "./workspaceApi";
import {
  buildWorkspaceProjectContextMenuItem,
  createWorkspaceProjectRekeyTracker,
  deriveWorkspaceProjectDescriptor,
  deriveWorkspaceProjectGroupTarget,
  findWorkspaceProjectRekeys,
  parseWorkspaceProjectContextMenuAction,
  workspaceIdsForGroup,
  type WorkspaceProjectLike,
} from "./workspaceProjects";

function repoIdentity(overrides: Partial<RepositoryIdentity> = {}): RepositoryIdentity {
  return {
    canonicalKey: "github.com/fide/fide",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/fide/fide.git",
    },
    rootPath: "/Users/chris/code/fide",
    displayName: "fide/fide",
    name: "fide",
    ...overrides,
  };
}

function project(overrides: Partial<WorkspaceProjectLike> = {}): WorkspaceProjectLike {
  return {
    environmentId: "env-mac",
    id: "proj-1",
    title: "fide",
    repositoryIdentity: repoIdentity(),
    ...overrides,
  };
}

function row(overrides: Partial<FideWorkspaceProject> = {}): FideWorkspaceProject {
  return {
    workspacePublicId: "workspace_fide",
    projectKey: "github.com/fide/fide",
    kind: "repository",
    label: "fide/fide",
    addedAt: 1,
    ...overrides,
  };
}

describe("deriveWorkspaceProjectDescriptor", () => {
  it("uses canonical repository key for git roots and monorepo subfolders without local paths", () => {
    const root = deriveWorkspaceProjectDescriptor(project());
    const subfolder = deriveWorkspaceProjectDescriptor(
      project({
        id: "proj-2",
        title: "web",
        repositoryIdentity: repoIdentity({ rootPath: "/Users/chris/code/fide" }),
      }),
    );

    expect(root).toEqual({
      key: "github.com/fide/fide",
      kind: "repository",
      localKey: "env-mac:proj-1",
      label: "fide/fide",
    });
    expect(subfolder?.key).toBe(root?.key);
    expect(subfolder?.key).not.toContain("/Users/");
  });

  it("uses upstream origin key for forks so clones share one workspace assignment", () => {
    const fork = deriveWorkspaceProjectDescriptor(
      project({
        repositoryIdentity: repoIdentity({
          canonicalKey: "github.com/chris/fide",
          origin: {
            canonicalKey: "github.com/fide/fide",
            displayName: "fide/fide",
          },
        }),
      }),
    );
    expect(fork?.key).toBe("github.com/fide/fide");
    expect(fork?.kind).toBe("repository");
  });

  it("matches the same repository across two environments", () => {
    const mac = deriveWorkspaceProjectDescriptor(project({ environmentId: "env-mac", id: "p1" }));
    const vps = deriveWorkspaceProjectDescriptor(project({ environmentId: "env-vps", id: "p9" }));
    expect(mac?.key).toBe("github.com/fide/fide");
    expect(vps?.key).toBe(mac?.key);
  });

  it("uses environmentId:projectId for non-git local folders", () => {
    const local = deriveWorkspaceProjectDescriptor(
      project({
        environmentId: "env-mac",
        id: "proj-local",
        title: "notes",
        repositoryIdentity: null,
      }),
    );
    expect(local).toEqual({
      key: "env-mac:proj-local",
      kind: "local",
      localKey: "env-mac:proj-local",
      label: "notes",
    });
  });

  it("returns null for scratch projects", () => {
    expect(
      deriveWorkspaceProjectDescriptor(
        project({ isScratch: true, repositoryIdentity: null, title: "No project" }),
      ),
    ).toBeNull();
  });
});

describe("matching and rekeying", () => {
  it("matches projects by canonical repository key or local key before rekey completes", () => {
    const localRow = row({
      projectKey: "env-mac:proj-1",
      kind: "local",
      label: "fide",
    });
    const gainedRemote = project({ environmentId: "env-mac", id: "proj-1" });
    expect([
      ...workspaceIdsForGroup({ displayName: "fide", memberProjects: [gainedRemote] }, [localRow]),
    ]).toEqual([localRow.workspacePublicId]);
  });

  it("computes rekey plans only when a project with local rows gains a repository identity", () => {
    const localRows = [
      row({ workspacePublicId: "workspace_fide", projectKey: "env-mac:proj-1", kind: "local" }),
      row({ workspacePublicId: "workspace_personal", projectKey: "env-mac:proj-1", kind: "local" }),
      row({ workspacePublicId: "workspace_fide", projectKey: "env-mac:proj-local", kind: "local" }),
    ];
    const plans = findWorkspaceProjectRekeys(
      [
        project({ environmentId: "env-mac", id: "proj-1" }),
        project({ environmentId: "env-mac", id: "proj-local", repositoryIdentity: null }),
        project({ environmentId: "env-mac", id: "proj-unrelated" }),
      ],
      localRows,
    );
    expect(plans).toEqual([
      {
        fromProjectKey: "env-mac:proj-1",
        toProjectKey: "github.com/fide/fide",
        toKind: "repository",
        label: "fide/fide",
      },
    ]);
  });

  it("deduplicates concurrent in-flight rekeys per key pair", () => {
    const tracker = createWorkspaceProjectRekeyTracker();
    const plan = { fromProjectKey: "env-mac:proj-1", toProjectKey: "github.com/fide/fide" };
    expect(tracker.tryStart(plan)).toBe(true);
    expect(tracker.tryStart(plan)).toBe(false);
    tracker.finish(plan);
    expect(tracker.tryStart(plan)).toBe(true);
  });

  it("matches multi-environment groups and tracks multi-workspace memberships", () => {
    const group = {
      displayName: "fide",
      memberProjects: [
        project({ environmentId: "env-mac", id: "p1" }),
        project({ environmentId: "env-vps", id: "p2" }),
      ],
    };
    const rows = [row({ workspacePublicId: "ws-1" }), row({ workspacePublicId: "ws-2" })];
    expect(deriveWorkspaceProjectGroupTarget(group)?.key).toBe("github.com/fide/fide");

    expect([...workspaceIdsForGroup(group, rows)].sort()).toEqual(["ws-1", "ws-2"]);
  });
});

describe("workspace project context menu", () => {
  const workspaces = [
    { publicId: "ws-fide", name: "Fide" },
    { publicId: "ws-personal", name: "Personal" },
  ];
  const group = {
    displayName: "fide",
    memberProjects: [project()],
  };

  it("omits menu items when signed out or for scratch projects", () => {
    expect(
      buildWorkspaceProjectContextMenuItem({
        group,
        workspaces,
        rows: [],
        isAuthenticated: false,
      }),
    ).toBeNull();
    expect(
      buildWorkspaceProjectContextMenuItem({
        group: {
          displayName: "No project",
          isScratch: true,
          memberProjects: [project({ isScratch: true })],
        },
        workspaces,
        rows: [],
        isAuthenticated: true,
      }),
    ).toBeNull();
  });

  it("marks assigned workspaces and parses toggle actions", () => {
    const item = buildWorkspaceProjectContextMenuItem({
      group,
      workspaces,
      rows: [row({ workspacePublicId: "ws-fide" })],
      isAuthenticated: true,
    });
    expect(item?.label).toBe("Workspaces");
    expect(item?.children).toEqual([
      { id: "fide-workspace-project:ws-fide", label: "Fide", checked: true },
      { id: "fide-workspace-project:ws-personal", label: "Personal", checked: false },
    ]);
    expect(parseWorkspaceProjectContextMenuAction("fide-workspace-project:ws-personal")).toBe(
      "ws-personal",
    );
    expect(parseWorkspaceProjectContextMenuAction("pin")).toBeNull();
  });
});
