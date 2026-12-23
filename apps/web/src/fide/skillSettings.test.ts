import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";
import {
  groupSkills,
  groupSkillFiles,
  matchesSkill,
  personalSkillTarget,
  projectSkillPath,
  skillSource,
  skillFilePath,
  skillPatch,
  skillRowName,
  skillSwitchReach,
} from "./skillSettings";

const project = ProjectId.make("app");
const settings = { disabledSkills: ["Review", "deploy"], projectSettingsOverrides: {} };

it("matches skill names without regard to case and keeps other environment switches", () => {
  expect(skillPatch(settings, undefined, ["review"], true)).toEqual({ disabledSkills: ["deploy"] });
  expect(skillPatch(settings, undefined, ["test"], false)).toEqual({
    disabledSkills: ["Review", "deploy", "test"],
  });
});

it("enables a disabled skill just for one project and restores inheritance when reversed", () => {
  const patch = skillPatch(settings, project, ["review"], true);
  expect(patch).toEqual({
    projectSettingsOverrides: { [project]: { disabledSkills: { review: false } } },
  });
  const local = {
    ...settings,
    projectSettingsOverrides: { [project]: { disabledSkills: { review: false } } },
  };
  expect(skillPatch(local, project, ["REVIEW"], false)).toEqual({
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
  expect(skillPatch(local, project, ["lint"], false)).toEqual({
    projectSettingsOverrides: {
      [project]: {
        mcpServers: { test: { enabled: false } },
        disabledSkills: { deploy: false, lint: true },
      },
    },
  });
});

it("switches a group in one patch, overriding only skills that differ from the environment", () => {
  expect(skillPatch(settings, undefined, ["review", "lint"], false)).toEqual({
    disabledSkills: ["deploy", "review", "lint"],
  });
  expect(skillPatch(settings, undefined, ["REVIEW", "deploy"], true)).toEqual({
    disabledSkills: [],
  });
  expect(skillPatch(settings, project, ["review", "lint"], false)).toEqual({
    projectSettingsOverrides: { [project]: { disabledSkills: { lint: true } } },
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

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claude");
const codexDriver = ProviderDriverKind.make("codex");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const listed = (name: string, providers = [codex]) => ({
  name,
  providers,
  settingsEnabled: false,
  enabled: false,
});
const source = (name: string, scope: string) => ({
  name,
  scope,
  path: "/skills/" + name + "/SKILL.md",
  enabled: true,
});

it("separates personal skills from built-in, plugin and unknown skills without hiding disabled rows", () => {
  const groups = groupSkills(
    [listed("council"), listed("imagegen"), listed("extension"), listed("unknown")],
    [
      {
        instanceId: codex,
        driver: codexDriver,
        skills: [
          source("Council", "user"),
          source("imagegen", "system"),
          source("extension", "plugin"),
        ],
      },
    ],
    undefined,
  );
  expect(groups.map((g) => [g.title, g.hint, g.providers, g.skills.map((s) => s.name)])).toEqual([
    ["Personal skills", "Across all projects", undefined, ["council"]],
    ["Plugins", "", [codex], ["extension"]],
    ["Built-in skills", "", [codex], ["imagegen"]],
    ["Other skills", "", undefined, ["unknown"]],
  ]);
});

it("uses the selected checkout and lists a shared skill only once", () => {
  const shared = listed("review", [codex, claude]);
  const providers = [
    {
      instanceId: codex,
      driver: codexDriver,
      skills: [source("review", "user")],
      workspaceSnapshots: [{ cwd: "/repo", skills: [source("review", "repo")] }],
    },
    { instanceId: claude, driver: claudeDriver, skills: [source("review", "personal")] },
  ];
  expect(groupSkills([shared], providers, "/repo")).toEqual([
    { id: "project", title: "Project skills", hint: "Lives in this repo", skills: [shared] },
  ]);
  expect(groupSkills([shared], providers, undefined).map((g) => g.title)).toEqual([
    "Personal skills",
  ]);
});

it("keeps account-synced Claude skills with their provider", () => {
  const name = "anthropic-skills:review";
  const groups = groupSkills(
    [listed(name, [claude])],
    [{ instanceId: claude, driver: claudeDriver, skills: [source(name, "user")] }],
    undefined,
  );
  expect(groups.map((g) => [g.id, g.providers])).toEqual([["synced", [claude]]]);
});

it("gives each plugin its own group, pools one-skill plugins and splits built-ins by provider", () => {
  const file = (name: string, scope = "plugin") => source(name, scope);
  const groups = groupSkills(
    [
      listed("Tools:lint", [codex]),
      listed("solo:run"),
      listed("tools:review", [codex, claude]),
      listed("alpha:a"),
      listed("alpha:b"),
      listed("imagegen"),
      listed("create", [claude]),
    ],
    [
      {
        instanceId: codex,
        driver: codexDriver,
        skills: [
          ...["Tools:lint", "solo:run", "tools:review", "alpha:a", "alpha:b"].map((n) => file(n)),
          file("imagegen", "system"),
        ],
      },
      {
        instanceId: claude,
        driver: claudeDriver,
        skills: [file("tools:review", "user"), file("create", "system")],
      },
    ],
    undefined,
  );
  expect(groups.map((g) => [g.title, g.providers, g.skills.length, g.collapsed])).toEqual([
    ["alpha", [codex], 2, undefined],
    ["Tools", [codex, claude], 2, undefined],
    ["Other plugins", [codex], 1, undefined],
    ["Built-in skills", [codex], 1, true],
    ["Built-in skills", [claude], 1, true],
  ]);
  expect(skillRowName("tools:review", "Tools")).toBe("review");
  expect(skillRowName("solo:run", undefined)).toBe("solo:run");
});

it("groups plugin skills by provider even when T3 reports them as personal, and keeps them read-only", () => {
  const name = "tools:review";
  const folder = "/home/me/plugins/tools/skills";
  const file = { ...source(name, "user"), path: folder + "/review/SKILL.md" };
  const cached = {
    ...file,
    path: "/home/me/.codex/plugins/cache/mk/tools/1/skills/review/SKILL.md",
  };
  const inClaude = { instanceId: claude, driver: claudeDriver, skills: [file] };
  const inCodex = { instanceId: codex, driver: codexDriver, skills: [cached] };
  const titles = (providers: (typeof inClaude)[]) =>
    groupSkills(
      [
        listed(
          name,
          providers.map((p) => p.instanceId),
        ),
      ],
      providers,
      undefined,
    ).map((g) => [g.title, g.providers]);
  expect(titles([inClaude])).toEqual([["Plugins", [claude]]]);
  expect(titles([inCodex])).toEqual([["Plugins", [codex]]]);
  expect(titles([inClaude, inCodex])).toEqual([["Plugins", [claude, codex]]]);
  // Codex allows a colon in an ordinary skill's name.
  expect(titles([{ ...inCodex, skills: [file] }])[0]?.[0]).toBe("Personal skills");
  const roots = [{ environmentId: "dev", workspaceRoot: folder }];
  expect(personalSkillTarget(file, claudeDriver, "dev", roots)).toBeNull();
  expect(projectSkillPath({ ...file, scope: "project" }, claudeDriver, folder)).toBeNull();
  const shared = groupSkillFiles(
    listed(name, [codex, claude]),
    [{ ...inCodex, skills: [file] }, inClaude],
    undefined,
  );
  expect(shared.files.map((f) => f.origin)).toEqual(["plugin"]);
});

it("reports which providers obey the skill switch", () => {
  const cursor = ProviderInstanceId.make("cursor");
  const drivers = {
    codex: codexDriver,
    claude: claudeDriver,
    cursor: ProviderDriverKind.make("cursor"),
  };
  const reach = (name: string) =>
    skillSwitchReach(listed(name, [codex, claude, cursor]), [
      { instanceId: codex, driver: drivers.codex },
      { instanceId: claude, driver: drivers.claude },
      { instanceId: cursor, driver: drivers.cursor },
    ]);
  expect(reach("review")).toEqual({
    hides: [codex, claude],
    ignores: [{ id: cursor, plugin: false }],
  });
  expect(reach("tools:review")).toEqual({
    hides: [codex],
    ignores: [
      { id: claude, plugin: true },
      { id: cursor, plugin: false },
    ],
  });
  // Synced skills are prefixed like plugins, but Claude does hide them.
  expect(reach("anthropic-skills:docx").hides).toEqual([codex, claude]);
});

it("uses the Files editor path only for skills within the selected checkout", () => {
  const skill = { name: "review", path: "/repo/.agents/skills/review/SKILL.md", scope: "repo" };
  expect(projectSkillPath(skill, codexDriver, "/repo")).toBe(".agents/skills/review/SKILL.md");
  expect(
    projectSkillPath({ ...skill, path: ".agents/skills/review/SKILL.md" }, codexDriver, "/repo"),
  ).toBe(".agents/skills/review/SKILL.md");
  expect(
    projectSkillPath(
      { ...skill, path: "C:\\Repo\\skills\\review\\SKILL.md" },
      codexDriver,
      "c:\\repo",
    ),
  ).toBe("skills/review/SKILL.md");
  expect(projectSkillPath(skill, codexDriver, undefined)).toBeNull();
  for (const path of [
    "/repo2/SKILL.md",
    "/repo/../private/SKILL.md",
    "~/skills/SKILL.md",
    "/repo/.codex/plugins/review/SKILL.md",
    "acp://review",
  ])
    expect(projectSkillPath({ ...skill, path }, codexDriver, "/repo")).toBeNull();
  for (const scope of ["system", "plugin", "personal"])
    expect(projectSkillPath({ ...skill, scope }, codexDriver, "/repo")).toBeNull();
});

it("edits a personal skill only under a registered root on its own environment", () => {
  const skill = { scope: "user", name: "council", path: "/home/me/.codex/skills/council/SKILL.md" };
  const folder = "/home/me/.codex/skills";
  const project = {
    environmentId: "dev",
    workspaceRoot: "/repo",
    trackedFolders: [{ path: folder }],
  };
  const target = { cwd: folder, relativePath: "council/SKILL.md" };
  expect(personalSkillTarget(skill, codexDriver, "dev", [project])).toEqual(target);
  expect(
    personalSkillTarget(skill, codexDriver, "dev", [
      { environmentId: "dev", workspaceRoot: folder },
    ]),
  ).toEqual(target);
  expect(personalSkillTarget(skill, codexDriver, "remote", [project])).toBeNull();
  expect(
    personalSkillTarget({ ...skill, path: folder + "/../config.toml" }, codexDriver, "dev", [
      project,
    ]),
  ).toBeNull();
  expect(
    personalSkillTarget({ ...skill, scope: "system" }, codexDriver, "dev", [project]),
  ).toBeNull();
});

it("resolves the provider's skill path until the checkout scan arrives, then respects checkout overrides", () => {
  const skill = { ...source("test", "repo"), path: "/repo/.agents/skills/test/SKILL.md" };
  const provider = { instanceId: codex, driver: codexDriver, skills: [skill] };
  expect(skillSource(provider, "/repo", "test")).toEqual(skill);
  expect(skillSource(provider, "/other", "test")).toBeUndefined();
  const checkout = { ...skill, path: "/repo/.codex/skills/test/SKILL.md" };
  expect(
    skillSource(
      { ...provider, workspaceSnapshots: [{ cwd: "/repo", skills: [checkout] }] },
      "/repo",
      "TEST",
    ),
  ).toEqual(checkout);
  expect(
    skillSource(
      { ...provider, workspaceSnapshots: [{ cwd: "/repo", skills: [] }] },
      "/repo",
      "test",
    ),
  ).toBeUndefined();
});

it("groups providers sharing one skill file and keeps separate files distinct", () => {
  const skill = listed("review", [codex, claude]);
  const entry = { ...source("review", "project"), path: ".agents/skills/review/SKILL.md" };
  const catalog = (instanceId: typeof codex, path: string) => ({
    instanceId,
    driver: instanceId === codex ? codexDriver : claudeDriver,
    skills: [],
    workspaceSnapshots: [{ cwd: "/repo", skills: [{ ...entry, path }] }],
  });
  const first = catalog(codex, entry.path);
  const shared = groupSkillFiles(skill, [first, catalog(claude, "/repo/" + entry.path)], "/repo");
  expect(shared.files.map((f) => f.providers)).toEqual([[codex, claude]]);
  const split = groupSkillFiles(
    skill,
    [first, catalog(claude, ".claude/skills/review/SKILL.md")],
    "/repo",
  );
  expect(split.files.map((f) => f.providers)).toEqual([[codex], [claude]]);
  const partial = groupSkillFiles(skill, [first], "/repo");
  expect(partial.missing).toEqual([claude]);
  expect(partial.files[0]?.providers).toEqual([codex]);
});
