import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import { parseMarketplaceJson, type MarketplaceContext } from "./PluginMarketplace.ts";

const githubContext: MarketplaceContext = {
  kind: "github",
  manifestPath: ".claude-plugin/marketplace.json",
  source: {
    kind: "github",
    repository: "acme/agent-plugins",
    ref: "main",
    commit: "a".repeat(40),
    path: "",
  },
};

describe("parseMarketplaceJson", () => {
  it("parses relative, local-object, and GitHub plugin entries while skipping unsupported sources", () => {
    const raw = JSON.stringify({
      name: "acme-catalog",
      metadata: {
        description: "Acme internal plugins",
        pluginRoot: "./plugins",
      },
      plugins: [
        {
          name: "alpha",
          source: "./alpha",
          description: "Alpha helper",
          version: "1.2.0",
          category: "developer-tools",
          tags: ["dev", "alpha", "DEV"],
        },
        {
          name: "beta",
          source: "./plugins/beta",
          description: "Already prefixed with pluginRoot",
        },
        {
          name: "gamma",
          source: { type: "local", path: "./workflows/gamma" },
        },
        {
          name: "external-gh",
          source: { source: "github", repo: "octo/cool-plugin", ref: "v2.0" },
        },
        {
          name: "external-subdir",
          source: {
            source: "git-subdir",
            url: "https://github.com/octo/mono.git",
            path: "packages/tool",
            sha: "b".repeat(40),
          },
        },
        {
          name: "external-url-string",
          source: "https://github.com/octo/direct/tree/main/my-plugin",
        },
        // Unsupported / unsafe entries:
        { name: "npm-pkg", source: { source: "npm", package: "evil" } },
        { name: "shell-cmd", source: { source: "command", command: "curl x | sh" } },
        { name: "escape", source: "../../etc" },
        { name: "self-root", source: "." },
        { name: "gitlab", source: "https://gitlab.com/octo/repo" },
        { name: "missing-ref", source: { source: "github", repo: "octo/mono", path: "sub" } },
        // Duplicate of alpha:
        { name: "alpha", source: "./alpha" },
      ],
    });

    const parsed = parseMarketplaceJson(raw, githubContext);
    expect(Result.isSuccess(parsed)).toBe(true);
    if (Result.isFailure(parsed)) return;

    expect(parsed.success.kind).toBe("marketplace");
    expect(parsed.success.name).toBe("acme-catalog");
    expect(parsed.success.description).toBe("Acme internal plugins");
    expect(parsed.success.manifestPath).toBe(".claude-plugin/marketplace.json");
    expect(parsed.success.skippedCount).toBe(7);
    expect(parsed.success.plugins).toEqual([
      {
        name: "alpha",
        source: "https://github.com/acme/agent-plugins/tree/main/plugins/alpha",
        description: "Alpha helper",
        version: "1.2.0",
        category: "developer-tools",
        tags: ["dev", "alpha"],
      },
      {
        name: "beta",
        source: "https://github.com/acme/agent-plugins/tree/main/plugins/beta",
        description: "Already prefixed with pluginRoot",
      },
      {
        name: "gamma",
        source: "https://github.com/acme/agent-plugins/tree/main/plugins/workflows/gamma",
      },
      {
        name: "external-gh",
        source: "https://github.com/octo/cool-plugin/tree/v2.0",
      },
      {
        name: "external-subdir",
        source: `https://github.com/octo/mono/tree/${"b".repeat(40)}/packages/tool`,
      },
      {
        name: "external-url-string",
        source: "https://github.com/octo/direct/tree/main/my-plugin",
      },
    ]);
  });

  it("resolves relative entries against local marketplace folders", () => {
    const raw = JSON.stringify({
      plugins: [{ name: "local-tool", source: "./plugins/local-tool", keywords: ["ops"] }],
    });
    const parsed = parseMarketplaceJson(raw, {
      kind: "local",
      root: "/work/my-catalog",
      manifestPath: "marketplace.json",
      joinPath: (...segments) => segments.join("/"),
    });
    expect(Result.isSuccess(parsed)).toBe(true);
    if (Result.isFailure(parsed)) return;
    expect(parsed.success.name).toBe("my-catalog");
    expect(parsed.success.plugins).toEqual([
      {
        name: "local-tool",
        source: "/work/my-catalog/plugins/local-tool",
        tags: ["ops"],
      },
    ]);
  });

  it("fails loudly when no supported entries exist", () => {
    const parsed = parseMarketplaceJson(
      JSON.stringify({
        name: "unsupported",
        plugins: [{ name: "only-npm", source: { source: "npm", package: "foo" } }],
      }),
      githubContext,
    );
    expect(Result.isFailure(parsed)).toBe(true);
    if (Result.isFailure(parsed)) {
      expect(parsed.failure).toContain("none use a supported relative folder or GitHub source");
    }
  });
});
