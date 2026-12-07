import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveInitialToolsScope } from "./FideToolsSurface";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const PROJ_1 = ProjectId.make("proj-1");
const PROJ_2 = ProjectId.make("proj-2");

describe("resolveInitialToolsScope", () => {
  it("scopes to the thread's project and environment when matched", () => {
    const scope = resolveInitialToolsScope(ENV_A, PROJ_1, [
      {
        projectKey: "repo:fide",
        memberProjects: [
          { id: PROJ_1, environmentId: ENV_A, physicalProjectKey: "env-a:/fide" },
          { id: PROJ_2, environmentId: ENV_B, physicalProjectKey: "env-b:/fide" },
        ],
      },
    ]);
    expect(scope).toEqual({ project: "repo:fide", machine: ENV_A });
  });

  it("includes checkout when the same environment has multiple checkouts in the group", () => {
    const scope = resolveInitialToolsScope(ENV_A, PROJ_2, [
      {
        projectKey: "repo:fide",
        memberProjects: [
          { id: PROJ_1, environmentId: ENV_A, physicalProjectKey: "env-a:/fide-1" },
          { id: PROJ_2, environmentId: ENV_A, physicalProjectKey: "env-a:/fide-2" },
        ],
      },
    ]);
    expect(scope).toEqual({
      project: "repo:fide",
      machine: ENV_A,
      checkout: "env-a:/fide-2",
    });
  });

  it("falls back to the thread's environment when there is no matching project", () => {
    expect(resolveInitialToolsScope(ENV_A, null, [])).toEqual({ machine: ENV_A });
    expect(resolveInitialToolsScope(ENV_A, PROJ_1, [])).toEqual({ machine: ENV_A });
  });
});
