import { describe, expect, it } from "vite-plus/test";

import { joinFullPath } from "./FideCopyablePath";

describe("joinFullPath", () => {
  it("joins a POSIX root and relative file path", () => {
    expect(joinFullPath("/home/ubuntu/.codex/skills/council", "SKILL.md")).toBe(
      "/home/ubuntu/.codex/skills/council/SKILL.md",
    );
    expect(joinFullPath("/home/ubuntu/plugin/", "scripts/run.sh")).toBe(
      "/home/ubuntu/plugin/scripts/run.sh",
    );
    expect(joinFullPath("/home/ubuntu/plugin", "./scripts/run.sh")).toBe(
      "/home/ubuntu/plugin/scripts/run.sh",
    );
  });

  it("joins a Windows root and relative file path using backslashes", () => {
    expect(joinFullPath("C:\\Users\\chris\\.codex\\skills\\council\\", "scripts/run.ps1")).toBe(
      "C:\\Users\\chris\\.codex\\skills\\council\\scripts\\run.ps1",
    );
  });

  it("keeps already-absolute file paths unchanged", () => {
    expect(joinFullPath("/home/ubuntu/plugin", "/opt/bin/server.mjs")).toBe("/opt/bin/server.mjs");
    expect(joinFullPath("C:\\plugin", "D:\\bin\\server.mjs")).toBe("D:\\bin\\server.mjs");
  });

  it("falls back cleanly when root is missing", () => {
    expect(joinFullPath(undefined, "SKILL.md")).toBe("SKILL.md");
    expect(joinFullPath("/home/ubuntu/plugin", "")).toBe("/home/ubuntu/plugin");
  });
});
