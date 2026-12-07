import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type FideClientProjectEntry,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isClientConfigDirty,
  isClientConfigReady,
  normalizeAllowedOrigins,
  resolveSelectedEnvironmentId,
  resolveSelectedProjectId,
  selectClientProjects,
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

const savedEntry: FideClientProjectEntry = {
  projectId: ProjectId.make("p1"),
  enabled: true,
  runtimeMode: "auto-accept-edits",
  turnLimitSeconds: 300,
  allowedOrigins: ["https://app.example.com"],
  a2a: {
    title: "Alpha agent",
    description: "Helps with Alpha",
    requireAuthForCard: false,
  },
  keys: [],
};

describe("selectClientProjects", () => {
  it("lists one environment's non-scratch projects by title", () => {
    expect(selectClientProjects(projects, envA).map((t) => t.projectId)).toEqual(["p1", "p2"]);
    expect(selectClientProjects(projects, envB)).toEqual([
      { environmentId: envB, projectId: "p1", title: "Alpha" },
    ]);
  });
});

describe("resolveSelectedEnvironmentId", () => {
  it("prefers explicit pick, then requested filter, then lone environment", () => {
    const two = [{ environmentId: envA }, { environmentId: envB }];
    expect(resolveSelectedEnvironmentId(two, envB, envA)).toBe(envB);
    expect(resolveSelectedEnvironmentId(two, null, envA)).toBe(envA);
    expect(resolveSelectedEnvironmentId(two, null, null)).toBeNull();
    expect(resolveSelectedEnvironmentId([{ environmentId: envA }], null, null)).toBe(envA);
    expect(resolveSelectedEnvironmentId([], envA, envB)).toBeNull();
  });
});

describe("resolveSelectedProjectId", () => {
  it("prefers explicit pick, then requested project, then lone project", () => {
    const listA = selectClientProjects(projects, envA);
    const listB = selectClientProjects(projects, envB);
    expect(resolveSelectedProjectId(listA, ProjectId.make("p2"), ProjectId.make("p1"))).toBe("p2");
    expect(resolveSelectedProjectId(listA, null, ProjectId.make("p2"))).toBe("p2");
    expect(resolveSelectedProjectId(listA, null, null)).toBeNull();
    expect(resolveSelectedProjectId(listB, null, null)).toBe("p1");
    expect(resolveSelectedProjectId(listB, ProjectId.make("p2"), null)).toBe("p1");
  });
});

describe("normalizeAllowedOrigins", () => {
  it("splits on newlines and commas and trims blanks", () => {
    expect(
      normalizeAllowedOrigins(" https://a.example , http://localhost:5173\n\nhttps://b.example "),
    ).toEqual(["https://a.example", "http://localhost:5173", "https://b.example"]);
  });
});

describe("isClientConfigDirty", () => {
  const customModel = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5-codex",
  };

  it("detects clean and dirty SDK drafts", () => {
    const cleanDraft = {
      surface: "sdk" as const,
      runtimeMode: "auto-accept-edits" as const,
      turnLimitSeconds: "300",
      modelSelection: undefined,
      allowedOriginsText: "https://app.example.com",
      a2aTitle: "",
      a2aDescription: "",
    };
    expect(isClientConfigDirty(savedEntry, cleanDraft)).toBe(false);
    expect(isClientConfigDirty(savedEntry, { ...cleanDraft, turnLimitSeconds: "600" })).toBe(true);
    expect(isClientConfigDirty(savedEntry, { ...cleanDraft, modelSelection: customModel })).toBe(
      true,
    );
    expect(isClientConfigDirty({ ...savedEntry, enabled: false }, cleanDraft)).toBe(true);
    expect(isClientConfigDirty(undefined, cleanDraft)).toBe(true);
  });

  it("detects clean and dirty A2A drafts", () => {
    const cleanA2a = {
      surface: "a2a" as const,
      runtimeMode: "auto-accept-edits" as const,
      turnLimitSeconds: "300",
      modelSelection: undefined,
      allowedOriginsText: "",
      a2aTitle: "Alpha agent",
      a2aDescription: "Helps with Alpha",
    };
    expect(isClientConfigDirty(savedEntry, cleanA2a)).toBe(false);
    expect(isClientConfigDirty(savedEntry, { ...cleanA2a, modelSelection: customModel })).toBe(
      true,
    );
    expect(
      isClientConfigDirty(
        { ...savedEntry, modelSelection: customModel },
        { ...cleanA2a, modelSelection: customModel },
      ),
    ).toBe(false);
    expect(isClientConfigDirty({ ...savedEntry, enabled: false }, cleanA2a)).toBe(true);
    expect(isClientConfigDirty(undefined, cleanA2a)).toBe(true);
  });
});

describe("isClientConfigReady", () => {
  const validA2a = {
    surface: "a2a" as const,
    runtimeMode: "auto-accept-edits" as const,
    turnLimitSeconds: "600",
    modelSelection: undefined,
    allowedOriginsText: "",
    a2aTitle: "Alpha agent",
    a2aDescription: "Plans trips.",
  };

  it("requires mode, turn limit, agent name, and description for A2A", () => {
    expect(isClientConfigReady(validA2a)).toBe(true);
    expect(isClientConfigReady({ ...validA2a, runtimeMode: null })).toBe(false);
    expect(isClientConfigReady({ ...validA2a, turnLimitSeconds: "" })).toBe(false);
    expect(isClientConfigReady({ ...validA2a, turnLimitSeconds: "10" })).toBe(false);
    expect(isClientConfigReady({ ...validA2a, a2aTitle: "   " })).toBe(false);
    expect(isClientConfigReady({ ...validA2a, a2aDescription: "  " })).toBe(false);
  });

  it("does not require agent name or description for SDK drafts", () => {
    expect(
      isClientConfigReady({ ...validA2a, surface: "sdk", a2aTitle: "", a2aDescription: "" }),
    ).toBe(true);
    expect(isClientConfigReady({ ...validA2a, surface: "sdk", runtimeMode: null })).toBe(false);
  });

  it("requires an explicit model when the project has no saved default model", () => {
    const customModel = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    };
    expect(isClientConfigReady(validA2a, { hasProjectDefaultModel: false })).toBe(false);
    expect(
      isClientConfigReady(
        { ...validA2a, modelSelection: customModel },
        { hasProjectDefaultModel: false },
      ),
    ).toBe(true);
    expect(isClientConfigReady(validA2a, { hasProjectDefaultModel: true })).toBe(true);
  });
});
