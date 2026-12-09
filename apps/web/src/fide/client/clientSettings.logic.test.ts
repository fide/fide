import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type FideEnvironmentApiKey,
  type FideProjectA2ACard,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  changedKeyAccessFields,
  isA2ACardDraftDirty,
  isA2ACardDraftReady,
  isSdkKeySetupReady,
  keyCoversScope,
  keyDraftFromKey,
  keyDraftSettings,
  keyUpdateInput,
  newKeyDraft,
  normalizeAllowedOrigins,
  parseTurnLimitSeconds,
  resolveSdkTargets,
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

const savedCard: FideProjectA2ACard = {
  projectId: ProjectId.make("p1"),
  enabled: true,
  title: "Alpha agent",
  description: "Helps with Alpha",
  requireAuthForCard: false,
};

const savedKey: FideEnvironmentApiKey = {
  id: "key-1",
  name: "Backend",
  prefix: "fide_proj_p1_",
  enabled: true,
  scope: { kind: "projects", projectIds: [ProjectId.make("p1")] },
  threadVisibility: "own-threads",
  accessLevel: "auto",
  protocols: ["sdk", "a2a"],
  turnLimitSeconds: 300,
  allowedOrigins: ["https://app.example.com"],
  createdAt: "2026-01-01T00:00:00.000Z",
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

describe("resolveSdkTargets", () => {
  it("resolves all-projects scope as an environment-wide key covering every project", () => {
    const listA = selectClientProjects(projects, envA);
    const resolved = resolveSdkTargets(listA, "all", null, null);
    expect(resolved.targets.map((t) => t.projectId)).toEqual(["p1", "p2"]);
    expect(resolved.keyScope).toEqual({ kind: "environment" });
    expect(resolveSdkTargets([], "all", null, null).keyScope).toBeNull();
  });

  it("resolves selected-projects scope from explicit picks, requested project, or lone project", () => {
    const listA = selectClientProjects(projects, envA);
    const listB = selectClientProjects(projects, envB);

    const requested = resolveSdkTargets(listA, "selected", null, ProjectId.make("p2"));
    expect(requested.targets.map((t) => t.projectId)).toEqual(["p2"]);
    expect(requested.keyScope).toEqual({ kind: "projects", projectIds: ["p2"] });

    const multi = resolveSdkTargets(
      listA,
      "selected",
      [ProjectId.make("p2"), ProjectId.make("p1"), ProjectId.make("missing")],
      null,
    );
    expect(multi.targets.map((t) => t.projectId)).toEqual(["p1", "p2"]);
    expect(multi.keyScope).toEqual({ kind: "projects", projectIds: ["p1", "p2"] });

    const none = resolveSdkTargets(listA, "selected", [], null);
    expect(none.targets).toEqual([]);
    expect(none.keyScope).toBeNull();

    const lone = resolveSdkTargets(listB, "selected", null, null);
    expect(lone.targets.map((t) => t.projectId)).toEqual(["p1"]);
    expect(lone.keyScope).toEqual({ kind: "projects", projectIds: ["p1"] });
  });
});

describe("normalizeAllowedOrigins", () => {
  it("splits on newlines and commas and trims blanks", () => {
    expect(
      normalizeAllowedOrigins(" https://a.example , http://localhost:5173\n\nhttps://b.example "),
    ).toEqual(["https://a.example", "http://localhost:5173", "https://b.example"]);
  });
});

describe("parseTurnLimitSeconds", () => {
  it("accepts whole numbers in range only", () => {
    expect(parseTurnLimitSeconds("600")).toBe(600);
    expect(parseTurnLimitSeconds("")).toBeNull();
    expect(parseTurnLimitSeconds("10")).toBeNull();
    expect(parseTurnLimitSeconds("90.5")).toBeNull();
    expect(parseTurnLimitSeconds("99999")).toBeNull();
  });
});

describe("keyDraftSettings", () => {
  const p1 = ProjectId.make("p1");

  it("round-trips a saved key through the form draft", () => {
    const result = keyDraftSettings(keyDraftFromKey(savedKey));
    expect(result).toEqual({
      settings: {
        name: "Backend",
        enabled: true,
        scope: { kind: "projects", projectIds: [p1] },
        threadVisibility: "own-threads",
        accessLevel: "auto",
        protocols: ["sdk", "a2a"],
        turnLimitSeconds: 300,
        allowedOrigins: ["https://app.example.com"],
      },
    });
  });

  it("keeps origins and model override when a protocol is unchecked", () => {
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
    const result = keyDraftSettings({
      ...keyDraftFromKey({ ...savedKey, modelSelection }),
      protocols: ["mcp"],
    });
    expect(result).toMatchObject({
      settings: {
        protocols: ["mcp"],
        allowedOrigins: ["https://app.example.com"],
        modelSelection,
      },
    });
  });

  it("names what is missing", () => {
    const draft = { ...newKeyDraft([p1]), name: "Key" };
    expect(keyDraftSettings({ ...draft, name: "  " })).toHaveProperty("error");
    expect(keyDraftSettings({ ...draft, protocols: [] })).toHaveProperty("error");
    expect(keyDraftSettings({ ...draft, projectIds: [] })).toHaveProperty("error");
    expect(keyDraftSettings({ ...draft, scopeMode: "environment", projectIds: [] })).toHaveProperty(
      "settings",
    );
    expect(keyDraftSettings({ ...draft, turnLimitSeconds: "1" })).toHaveProperty("error");
  });
});

describe("keyUpdateInput", () => {
  it("restates the key's settings with the new enabled state", () => {
    expect(keyUpdateInput(savedKey, { enabled: false })).toEqual({
      keyId: "key-1",
      name: "Backend",
      enabled: false,
      scope: savedKey.scope,
      threadVisibility: "own-threads",
      accessLevel: "auto",
      protocols: ["sdk", "a2a"],
      turnLimitSeconds: 300,
      allowedOrigins: ["https://app.example.com"],
    });
  });
});

describe("changedKeyAccessFields", () => {
  it("lists only narrowed settings that drop open streams", () => {
    const draft = keyDraftFromKey(savedKey);
    expect(changedKeyAccessFields(savedKey, draft)).toEqual([]);
    expect(
      changedKeyAccessFields(savedKey, { ...draft, name: "Renamed", turnLimitSeconds: "900" }),
    ).toEqual([]);
    // Widening never drops open streams.
    expect(
      changedKeyAccessFields(savedKey, {
        ...draft,
        scopeMode: "environment",
        accessLevel: "full-access",
        threadVisibility: "all-threads",
        protocols: ["mcp", "sdk", "a2a"],
        allowedOriginsText: "https://app.example.com\nhttps://other.example.com",
      }),
    ).toEqual([]);
    // Narrowing each field reports it.
    expect(
      changedKeyAccessFields(
        {
          ...savedKey,
          scope: { kind: "environment" },
          threadVisibility: "all-threads",
        },
        {
          ...draft,
          scopeMode: "projects",
          projectIds: [ProjectId.make("p1")],
          accessLevel: "read-only",
          threadVisibility: "own-threads",
          protocols: ["sdk"],
          allowedOriginsText: "",
        },
      ),
    ).toEqual(["projects", "permissions", "thread visibility", "protocols", "allowed origins"]);
  });
});

describe("keyCoversScope", () => {
  const p1 = ProjectId.make("p1");
  const p2 = ProjectId.make("p2");
  const environmentKey = { ...savedKey, scope: { kind: "environment" } as const };

  it("requires an environment-wide key for an all-projects setup", () => {
    expect(keyCoversScope(environmentKey, { kind: "environment" }, [p1, p2])).toBe(true);
    expect(keyCoversScope(savedKey, { kind: "environment" }, [p1])).toBe(false);
  });

  it("requires every selected project to be reachable", () => {
    const scope = { kind: "projects", projectIds: [p1, p2] } as const;
    expect(keyCoversScope(environmentKey, scope, [p1, p2])).toBe(true);
    expect(keyCoversScope(savedKey, scope, [p1, p2])).toBe(false);
    expect(keyCoversScope(savedKey, { kind: "projects", projectIds: [p1] }, [p1])).toBe(true);
  });
});

describe("isSdkKeySetupReady", () => {
  const customModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
  const draft = {
    name: "Backend",
    accessLevel: "auto" as const,
    turnLimitSeconds: "600",
    modelSelection: undefined,
  };

  it("requires a name, permissions, and a valid turn limit", () => {
    expect(isSdkKeySetupReady(draft, { hasProjectDefaultModel: true })).toBe(true);
    expect(isSdkKeySetupReady({ ...draft, name: " " }, { hasProjectDefaultModel: true })).toBe(
      false,
    );
    expect(
      isSdkKeySetupReady({ ...draft, accessLevel: null }, { hasProjectDefaultModel: true }),
    ).toBe(false);
    expect(
      isSdkKeySetupReady({ ...draft, turnLimitSeconds: "10" }, { hasProjectDefaultModel: true }),
    ).toBe(false);
  });

  it("requires an explicit model when a project has no default model", () => {
    expect(isSdkKeySetupReady(draft, { hasProjectDefaultModel: false })).toBe(false);
    expect(
      isSdkKeySetupReady(
        { ...draft, modelSelection: customModel },
        { hasProjectDefaultModel: false },
      ),
    ).toBe(true);
  });
});

describe("A2A Agent Card drafts", () => {
  const draft = {
    title: "Alpha agent",
    description: "Helps with Alpha",
    requireAuthForCard: false,
  };

  it("requires a name and description", () => {
    expect(isA2ACardDraftReady(draft)).toBe(true);
    expect(isA2ACardDraftReady({ ...draft, title: "   " })).toBe(false);
    expect(isA2ACardDraftReady({ ...draft, description: "  " })).toBe(false);
    expect(isA2ACardDraftReady({ ...draft, title: "x".repeat(201) })).toBe(false);
  });

  it("is dirty when unpublished, off, or edited", () => {
    expect(isA2ACardDraftDirty(savedCard, draft)).toBe(false);
    expect(isA2ACardDraftDirty(savedCard, { ...draft, requireAuthForCard: true })).toBe(true);
    expect(isA2ACardDraftDirty(savedCard, { ...draft, description: "Other" })).toBe(true);
    expect(isA2ACardDraftDirty({ ...savedCard, enabled: false }, draft)).toBe(true);
    expect(isA2ACardDraftDirty(undefined, draft)).toBe(true);
  });
});
