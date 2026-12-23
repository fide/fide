import { expect, it } from "vite-plus/test";
import { sourceStatus, sourceChanged, updateSourceText } from "./appSourceDraft";

const files = [
  { path: "a.ts", content: "one" },
  { path: "skills/check/SKILL.md", content: "two" },
  { path: "img.png", content: "YQ==", encoding: "base64" },
  { path: "asset", object: "ref", size: 4 },
] as const;

it("retains edits across file switches and recognizes undo to the original contents", () => {
  const first = updateSourceText(files, "a.ts", "changed");
  const both = updateSourceText(first, "skills/check/SKILL.md", "updated");
  expect(both.slice(0, 2)).toEqual([
    { path: "a.ts", content: "changed" },
    { path: "skills/check/SKILL.md", content: "updated" },
  ]);
  const second = updateSourceText(both, "a.ts", "one");
  expect(sourceChanged(files, second)).toBe(true);
  expect(sourceChanged(files, updateSourceText(second, "skills/check/SKILL.md", "two"))).toBe(
    false,
  );
});
it("keeps binary files intact and detects additions, removals and replacements", () => {
  const untouched = updateSourceText(updateSourceText(files, "img.png", ""), "asset", "");
  expect(untouched).toEqual(files);
  expect(sourceChanged(files, untouched)).toBe(false);
  const extra = { path: "b.ts", content: "" };
  expect(sourceChanged(files, [...files, extra])).toBe(true);
  expect(sourceChanged(files, files.slice(1))).toBe(true);
  expect(sourceChanged(files, [extra, ...files.slice(1)])).toBe(true);
});

it("distinguishes editing, saving and deploying even when an older build has no source revision", () => {
  expect(sourceStatus(true, "one", "one")).toBe("Unsaved changes");
  expect(sourceStatus(false, "two", "one")).toBe("Undeployed changes");
  expect(sourceStatus(false, "two", "two")).toBe("Up to date");
  expect(sourceStatus(false, "two", undefined)).toBe("Not deployed");
  expect(sourceStatus(false, "two", null)).toBe("Deployed revision unknown");
});
