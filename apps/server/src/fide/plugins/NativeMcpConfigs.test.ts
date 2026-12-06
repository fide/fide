// @effect-diagnostics nodeBuiltinImport:off -- Native config fixtures live in isolated OS directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { resolveNativeMcp, scanNativeMcp } from "./NativeMcpConfigs.ts";

it.effect(
  "scans user and project configs, reports broken files, and redacts transport summaries",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const homeDir = yield* Effect.acquireRelease(
          Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fide-native-mcp-"))),
          (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
        );
        const projectRoot = NodePath.join(homeDir, "project");
        const options = {
          homeDir,
          projectRoot,
          env: {
            CODEX_HOME: NodePath.join(homeDir, "codex"),
            OPENCODE_CONFIG: NodePath.join(homeDir, "custom.jsonc"),
          },
        };
        const configs = {
          ".claude.json": JSON.stringify({
            mcpServers: {
              claudeUser: {
                command: "node",
                args: ["header-secret", "--url=https://example.test/mcp?token=stdio-query"],
                env: { KEY: "header-secret" },
              },
            },
            projects: {
              [projectRoot]: {
                mcpServers: { claudeProject: { command: "node" } },
                disabledMcpServers: ["claudeProject"],
              },
            },
          }),
          "project/.mcp.json": '{"mcpServers":{"claudeFile":{"command":"node"}}}',
          "codex/config.toml": '[mcp_servers.codexUser]\ncommand = "node"',
          "project/.codex/config.toml":
            '[mcp_servers.codexProject]\nurl = "https://example.test/mcp"',
          ".config/opencode/opencode.jsonc":
            '{ // comment\n "mcp": {"local":{"type":"local","command":["npx","example"],"environment":{"KEY":"local-secret"},"enabled":false},},}',
          "custom.jsonc":
            '{"mcp":{"servers":{"remote":{"type":"remote","url":"https://user:password@example.test/mcp?token=query-secret","headers":{"Authorization":"remote-secret"}}}}}',
          "project/.cursor/mcp.json": '{"mcpServers":{"cursor":{"command":"node"}}}',
          ".kiro/settings/mcp.json": '{"mcpServers":{"kiro":{"command":"node"}}}',
          ".pi/agent/mcp.json": '{"mcpServers":{"pi":{"command":"node"}}}',
          ".gemini/antigravity/mcp_config.json": '{"mcpServers":{"anti":{"command":"node"}}}',
          ".gemini/config/mcp_config.json": '{"unexpected-secret":',
        };
        yield* Effect.promise(async () => {
          for (const [name, contents] of Object.entries(configs)) {
            const file = NodePath.join(homeDir, name);
            await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
            await NodeFSP.writeFile(file, contents);
          }
        });
        const { entries, issues } = yield* scanNativeMcp(options);
        const servers = entries.map(({ server }) => server);
        expect(servers.map(({ name }) => name).sort()).toEqual([
          "anti",
          "claudeFile",
          "claudeProject",
          "claudeUser",
          "codexProject",
          "codexUser",
          "cursor",
          "kiro",
          "local",
          "pi",
          "remote",
        ]);
        expect(issues).toEqual([
          {
            provider: "antigravity",
            filePath: NodePath.join(homeDir, ".gemini/config/mcp_config.json"),
            message: expect.stringContaining("Invalid JSON"),
          },
        ]);
        expect(JSON.stringify(servers)).not.toMatch(
          /header-secret|password|query-secret|remote-secret|local-secret|stdio-query/,
        );
        expect(servers.find(({ name }) => name === "remote")).toMatchObject({
          summary: "https://example.test/mcp",
          hasSecrets: true,
        });
        expect(servers.find(({ name }) => name === "local")).toMatchObject({
          summary: "npx example",
          disabled: true,
          hasSecrets: true,
        });
        expect(servers.find(({ name }) => name === "claudeProject")).toMatchObject({
          scope: "project",
          disabled: true,
          hasSecrets: false,
        });

        const project = servers.find(({ name }) => name === "claudeFile")!;
        const denied = yield* resolveNativeMcp({ homeDir, env: {} }, project).pipe(Effect.flip);
        expect(denied.message).toContain("allowed native MCP");
        const badKey = yield* resolveNativeMcp(options, {
          ...project,
          keyPath: ["private", "claudeFile"],
        }).pipe(Effect.flip);
        expect(badKey.message).toContain("allowed native MCP");
        const aliased = NodePath.join(projectRoot, "opencode.json");
        yield* Effect.promise(() =>
          NodeFSP.symlink(NodePath.join(homeDir, "custom.jsonc"), aliased),
        );
        const outside = yield* resolveNativeMcp(options, {
          filePath: aliased,
          format: "json",
          keyPath: ["mcp", "servers", "remote"],
        }).pipe(Effect.flip);
        expect(outside.message).toContain("outside");
      }),
    ),
);

it.effect("ports Codex env references, fx discovery, droppedKeys, and SSE flags", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const homeDir = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fide-native-mcp-"))),
        (dir) => Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true })),
      );
      const writeFile = async (rel: string, content: string) => {
        const full = NodePath.join(homeDir, rel);
        await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
        await NodeFSP.writeFile(full, content, "utf8");
      };
      yield* Effect.promise(() =>
        Promise.all([
          writeFile(
            ".codex/config.toml",
            [
              "[mcp_servers.cli]",
              'command = "npx"',
              'args = ["demo"]',
              'env_vars = ["OPENAI_API_KEY"]',
              "startup_timeout_sec = 30",
              "[mcp_servers.api]",
              'url = "https://api.example.test/mcp"',
              'bearer_token_env_var = "API_TOKEN"',
              "[mcp_servers.api.env_http_headers]",
              'X-Team = "TEAM_ID"',
            ].join("\n"),
          ),
          writeFile(
            ".fx/mcp.json",
            JSON.stringify({
              mcpServers: {
                legacy: {
                  type: "sse",
                  url: "https://legacy.example.test/sse",
                  autoApprove: ["read"],
                },
              },
            }),
          ),
        ]),
      );
      const { entries, issues } = yield* scanNativeMcp({ homeDir, env: {} });
      expect(issues).toEqual([]);
      const cli = entries.find(({ server }) => server.name === "cli");
      expect(cli?.server.droppedKeys).toEqual(["startup_timeout_sec"]);
      expect(cli?.transport).toMatchObject({
        type: "stdio",
        env: [{ name: "OPENAI_API_KEY", value: "${OPENAI_API_KEY:-}", sensitive: false }],
      });
      const api = entries.find(({ server }) => server.name === "api");
      expect(api?.transport).toMatchObject({
        type: "http",
        headers: [
          { name: "Authorization", value: "Bearer ${API_TOKEN}", sensitive: false },
          { name: "X-Team", value: "${TEAM_ID:-}", sensitive: false },
        ],
      });
      const legacy = entries.find(({ server }) => server.name === "legacy");
      expect(legacy?.server).toMatchObject({
        provider: "fx",
        unsupported: "sse",
        droppedKeys: ["autoApprove"],
      });
    }),
  ),
);
