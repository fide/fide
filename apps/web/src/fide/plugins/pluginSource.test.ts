import type { FidePluginSource } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  commitDiffers,
  githubInstallUrl,
  githubTreeUrl,
  looksLikeUrl,
  shortCommit,
  sourceLabel,
} from "./pluginSource";

const commit = "0123456789abcdef0123456789abcdef01234567";
const source = (path: string): FidePluginSource => ({
  kind: "github",
  repository: "fide/plugins",
  ref: "main",
  commit,
  path,
});

it("links a plugin's folder at the pinned commit", () => {
  expect(githubTreeUrl(source("plugins/joke"))).toBe(
    `https://github.com/fide/plugins/tree/${commit}/plugins/joke`,
  );
  expect(githubTreeUrl(source("plugins/a b"))).toBe(
    `https://github.com/fide/plugins/tree/${commit}/plugins/a%20b`,
  );
  expect(githubTreeUrl(source(""))).toBe(`https://github.com/fide/plugins/tree/${commit}`);
  expect(shortCommit(source(""))).toBe("0123456");
  expect(sourceLabel(source("plugins/joke"))).toBe("fide/plugins/plugins/joke");
  expect(sourceLabel(source(""))).toBe("fide/plugins");
});

it("tells a URL from a folder path", () => {
  expect(looksLikeUrl(" https://github.com/fide/plugins/tree/main/plugins/joke ")).toBe(true);
  expect(looksLikeUrl("/home/me/plugins/joke")).toBe(false);
  expect(looksLikeUrl("~/plugins")).toBe(false);
  expect(looksLikeUrl("C:\\plugins\\joke")).toBe(false);
});

it("names the recorded ref when installing the same source elsewhere", () => {
  expect(githubInstallUrl(source("plugins/joke"))).toBe(
    "https://github.com/fide/plugins/tree/main/plugins/joke",
  );
  expect(githubInstallUrl({ ...source(""), ref: "release/1.x" })).toBe(
    "https://github.com/fide/plugins/tree/release/1.x",
  );
  expect(githubInstallUrl({ ...source("plugins/a b"), ref: commit })).toBe(
    `https://github.com/fide/plugins/tree/${commit}/plugins/a%20b`,
  );
});

it("notices a different commit than the one recorded elsewhere", () => {
  expect(commitDiffers(source("x"), source("x"))).toBe(false);
  expect(commitDiffers(source("x"), { ...source("x"), commit: "f".repeat(40) })).toBe(true);
  expect(commitDiffers(source("x"), undefined)).toBe(false);
});
