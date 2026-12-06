import { assert, describe, it } from "@effect/vitest";
import * as Result from "effect/Result";

import {
  looksLikeUrl,
  parseGitHubPluginUrl,
  parseLsRemote,
  resolveTree,
  type RemoteRefs,
} from "./GitHubPluginUrl.ts";

const parsed = (url: string) => {
  const result = parseGitHubPluginUrl(url);
  assert.isTrue(Result.isSuccess(result), `expected ${url} to parse`);
  if (Result.isFailure(result)) throw new Error(result.failure);
  return result.success;
};

const rejected = (url: string) => {
  const result = parseGitHubPluginUrl(url);
  assert.isTrue(Result.isFailure(result), `expected ${url} to be rejected`);
  return Result.isFailure(result) ? result.failure : "";
};

describe("parseGitHubPluginUrl", () => {
  it("reads a repository root, with or without .git and a trailing slash", () => {
    for (const url of [
      "https://github.com/fide/plugins",
      "https://github.com/fide/plugins/",
      "https://github.com/fide/plugins.git",
      "https://GitHub.com/fide/plugins.git/",
      "https://github.com/fide/plugins?tab=readme#top",
    ]) {
      assert.deepStrictEqual(parsed(url), { repository: "fide/plugins", tree: [] });
    }
  });

  it("keeps everything after /tree/ for the remote to split into ref and folder", () => {
    assert.deepStrictEqual(
      parsed("https://github.com/fide/plugins/tree/main/plugins/joke").tree,
      ["main", "plugins", "joke"],
    );
    assert.deepStrictEqual(parsed("https://github.com/fide/plugins/tree/main/").tree, [
      "main",
    ]);
    assert.deepStrictEqual(
      parsed("https://github.com/fide/plugins/tree/feature/x/plugins/a%20b").tree,
      ["feature", "x", "plugins", "a b"],
    );
  });

  it("rejects other hosts, schemes, credentials, file URLs, and malformed repositories", () => {
    assert.include(rejected("https://gitlab.com/a/b"), "github.com");
    assert.include(rejected("https://github.example.com/a/b"), "github.example.com");
    assert.include(rejected("https://github.com.evil.test/a/b"), "github.com.evil.test");
    assert.include(rejected("file:///tmp/repo"), "file:");
    assert.include(rejected("http://github.com/a/b"), "https://");
    assert.include(rejected("https://user:secret@github.com/a/b"), "username and password");
    assert.notInclude(rejected("https://user:secret@github.com/a/b"), "secret");
    assert.include(rejected("https://github.com/only-owner"), "name a repository");
    assert.include(rejected("https://github.com/a/b/blob/main/plugin.json"), "/blob/");
    assert.include(rejected("https://github.com/a/b/tree"), "no branch");
    assert.include(rejected("not a url"), "not a valid URL");
  });

  it("rejects a folder name that decodes to a separator or dot segment", () => {
    assert.include(rejected("https://github.com/a/b/tree/main/plugins/..%2Fjoke"), "unusable");
    assert.include(rejected("https://github.com/a/b/tree/main/plugins%2F..%2F..%2Fx"), "unusable");
    assert.include(rejected("https://github.com/a/b/tree/main/a%5Cb"), "unusable");
    assert.include(rejected("https://github.com/a/b/tree/main/%00"), "unusable");
    assert.include(rejected("https://github.com/a/b/tree/main/%E0%A4%A"), "malformed");
  });

  it("rejects git's own folder, colons, and segments that become dot segments", () => {
    for (const segment of [
      ".git",
      ".GIT",
      "%2egit",
      ".git.",
      ".git%20",
      "c:",
      "a:b",
      "a%3Ab",
      "...",
      "..%20",
      ".%20.",
      "%20",
    ]) {
      assert.include(
        rejected(`https://github.com/a/b/tree/main/plugins/${segment}/x`),
        "unusable",
        segment,
      );
    }
    // The branch segment is checked like any other.
    assert.include(rejected("https://github.com/a/b/tree/.git/x"), "unusable");
    assert.include(rejected("https://github.com/a/.git"), "name a repository");
    assert.include(rejected("https://github.com/a/.GIT/"), "name a repository");
    assert.include(rejected("https://github.com/a/.../tree/main"), "name a repository");
    // Dotted names that are not git's folder are fine.
    assert.deepStrictEqual(parsed("https://github.com/a/.github/tree/main/.claude-plugin").tree, [
      "main",
      ".claude-plugin",
    ]);
    assert.deepStrictEqual(parsed("https://github.com/a/b/tree/main/v1.2/x.git-tools").tree, [
      "main",
      "v1.2",
      "x.git-tools",
    ]);
  });
});

describe("looksLikeUrl", () => {
  it("separates URLs from folder paths", () => {
    assert.isTrue(looksLikeUrl("https://github.com/a/b"));
    assert.isTrue(looksLikeUrl("file:///tmp/x"));
    assert.isFalse(looksLikeUrl("/home/me/plugins/joke"));
    assert.isFalse(looksLikeUrl("~/plugins"));
  });
});

const refs = (branches: string[], tags: string[] = []): RemoteRefs => ({
  branches: new Set(branches),
  tags: new Set(tags),
});

const resolved = (tree: string[], remote: RemoteRefs) => {
  const result = resolveTree(tree, remote);
  assert.isTrue(Result.isSuccess(result));
  if (Result.isFailure(result)) throw new Error(result.failure);
  return result.success;
};

describe("resolveTree", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";

  it("takes the longest branch or tag that prefixes the URL", () => {
    const remote = refs(["main", "feature", "feature/x"], ["v1", "release/2/plugins"]);
    assert.deepStrictEqual(resolved(["main", "plugins", "joke"], remote), {
      kind: "branch",
      name: "main",
      path: "plugins/joke",
    });
    assert.deepStrictEqual(resolved(["feature", "x", "plugins", "joke"], remote), {
      kind: "branch",
      name: "feature/x",
      path: "plugins/joke",
    });
    assert.deepStrictEqual(resolved(["v1", "plugins"], remote), {
      kind: "tag",
      name: "v1",
      path: "plugins",
    });
    assert.deepStrictEqual(resolved(["release", "2", "plugins"], remote), {
      kind: "tag",
      name: "release/2/plugins",
      path: "",
    });
  });

  it("prefers a branch over a tag of the same name", () => {
    assert.strictEqual(resolved(["dev", "p"], refs(["dev"], ["dev"])).kind, "branch");
  });

  it("reads a 40-character commit only when no ref has that name", () => {
    assert.deepStrictEqual(resolved([sha.toUpperCase(), "plugins", "joke"], refs(["main"])), {
      kind: "commit",
      name: sha,
      path: "plugins/joke",
    });
    assert.strictEqual(resolved([sha, "p"], refs([sha])).kind, "branch");
  });

  it("names what it could not match", () => {
    const result = resolveTree(["nope", "plugins"], refs(["main"]));
    assert.isTrue(Result.isFailure(result));
    if (Result.isSuccess(result)) return;
    assert.include(result.failure, "nope/plugins");
    assert.isTrue(Result.isFailure(resolveTree(["abc1234", "plugins"], refs(["main"]))));
  });
});

describe("parseLsRemote", () => {
  it("reads the default branch, branches, and tags, skipping peeled tags", () => {
    const sha = "a".repeat(40);
    const output = [
      "ref: refs/heads/trunk\tHEAD",
      `${sha}\tHEAD`,
      `${sha}\trefs/heads/trunk`,
      `${sha}\trefs/heads/feature/x`,
      `${sha}\trefs/tags/v1`,
      `${sha}\trefs/tags/v1^{}`,
      "",
    ].join("\n");
    const list = parseLsRemote(output);
    assert.strictEqual(list.defaultBranch, "trunk");
    assert.deepStrictEqual([...list.branches], ["trunk", "feature/x"]);
    assert.deepStrictEqual([...list.tags], ["v1"]);
  });

  it("reports no default branch for an empty repository", () => {
    const list = parseLsRemote("");
    assert.isNull(list.defaultBranch);
    assert.strictEqual(list.branches.size, 0);
  });
});
