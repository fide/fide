import { expect, it } from "vite-plus/test";

import { summarizeSkillFolder } from "./skillFiles.logic";

it("groups nested files under their top-level folder and keeps top-level files", () => {
  expect(
    summarizeSkillFolder([
      { path: "references/cli.md", size: 2_000 },
      { path: "SKILL.md", size: 8_000 },
      { path: "scripts/run.sh", size: 100 },
      { path: "references/deep/ci.md", size: 3_000 },
      { path: "LICENSE", size: 1_000 },
    ]),
  ).toEqual([
    { kind: "folder", name: "references", fileCount: 2, size: 5_000 },
    { kind: "folder", name: "scripts", fileCount: 1, size: 100 },
    { kind: "file", path: "LICENSE", size: 1_000 },
    { kind: "file", path: "SKILL.md", size: 8_000 },
  ]);
});
