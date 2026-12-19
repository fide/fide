import { ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { matchesSkill, skillFilePath, skillPatch } from "./skillSettings";

const project = ProjectId.make("app");
const settings = { disabledSkills: ["Review", "deploy"], projectSettingsOverrides: {} };

it("matches skill names without regard to case and keeps other environment switches", () => {
  expect(skillPatch(settings, undefined, "review", true)).toEqual({ disabledSkills: ["deploy"] });
  expect(skillPatch(settings, undefined, "test", false)).toEqual({
    disabledSkills: ["Review", "deploy", "test"],
  });
});

it("enables a disabled skill just for one project and restores inheritance when reversed", () => {
  const patch = skillPatch(settings, project, "review", true);
  expect(patch).toEqual({
    projectSettingsOverrides: { [project]: { disabledSkills: { review: false } } },
  });
  const local = {
    ...settings,
    projectSettingsOverrides: { [project]: { disabledSkills: { review: false } } },
  };
  expect(skillPatch(local, project, "REVIEW", false)).toEqual({
    projectSettingsOverrides: { [project]: null },
  });
});

it("preserves unrelated project overrides and other skills", () => {
  const local = {
    ...settings,
    projectSettingsOverrides: {
      [project]: { mcpServers: { test: { enabled: false } }, disabledSkills: { deploy: false } },
    },
  };
  expect(skillPatch(local, project, "lint", false)).toEqual({
    projectSettingsOverrides: {
      [project]: {
        mcpServers: { test: { enabled: false } },
        disabledSkills: { deploy: false, lint: true },
      },
    },
  });
});

it("combines case-insensitive name and description search with the provider filter", () => {
  const skill = {
    name: "Review",
    description: "Check changes",
    providers: [ProviderInstanceId.make("codex")],
  };
  expect(matchesSkill(skill, " REVIEW ", "")).toBe(true);
  expect(matchesSkill(skill, "changes", "codex")).toBe(true);
  expect(matchesSkill(skill, "review", "other")).toBe(false);
  expect(matchesSkill(skill, "deploy", "codex")).toBe(false);
});

it("resolves files on the destination and rejects virtual and ambiguous paths", () => {
  expect(skillFilePath("acp://agent/review", "/repo")).toBeNull();
  expect(skillFilePath("SKILL.md", undefined)).toBeNull();
  expect(skillFilePath("../SKILL.md", "/repo")).toBeNull();
  expect(skillFilePath(".agents/a/SKILL.md", "/repo")).toBe("/repo/.agents/a/SKILL.md");
  expect(skillFilePath("~/skills/a/SKILL.md", undefined)).toBe("~/skills/a/SKILL.md");
  expect(skillFilePath("C:\\skills\\SKILL.md", "/repo")).toBe("C:\\skills\\SKILL.md");
});
