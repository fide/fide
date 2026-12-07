import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveClientProject,
  selectClientProjects,
  validateClientProjectSearch,
} from "./clientSettings.logic";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const project = (id: string, environmentId: EnvironmentId, title: string, isScratch?: boolean) => ({
  id: ProjectId.make(id),
  environmentId,
  title,
  ...(isScratch === undefined ? {} : { isScratch }),
});

const projects = [
  project("p2", envA, "Zeta"),
  project("p1", envA, "Alpha"),
  project("p1", envB, "Alpha"),
  project("scratch", envA, "Scratch", true),
];

describe("validateClientProjectSearch", () => {
  it("keeps a trimmed non-empty project id", () => {
    expect(validateClientProjectSearch({ clientProject: " p1 " })).toEqual({ clientProject: "p1" });
    expect(validateClientProjectSearch({ clientProject: "  " })).toEqual({});
    expect(validateClientProjectSearch({ clientProject: 3 })).toEqual({});
    expect(validateClientProjectSearch({})).toEqual({});
  });
});

describe("selectClientProjects", () => {
  it("lists one environment's non-scratch projects by title", () => {
    expect(selectClientProjects(projects, envA).map((t) => t.projectId)).toEqual(["p1", "p2"]);
    expect(selectClientProjects(projects, envB)).toEqual([
      { environmentId: envB, projectId: "p1", title: "Alpha" },
    ]);
  });
});

describe("resolveClientProject", () => {
  const targets = selectClientProjects(projects, envA);

  it("finds the named project", () => {
    expect(resolveClientProject(targets, "p2")?.title).toBe("Zeta");
  });

  it("returns null when the environment has no such project", () => {
    expect(resolveClientProject(targets, "missing")).toBeNull();
    expect(resolveClientProject(targets, "scratch")).toBeNull();
  });
});
