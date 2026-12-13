import type { FidePluginHook } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { hookToolProblems, PluginManifestError, readPluginFolder } from "./PluginManifest.ts";

const pluginSchema = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const mcpSchema = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const json = (value: unknown) => JSON.stringify(value, null, 2);

/** Writes `files` (relative path to contents) into a fresh temp folder and returns its path. */
const fixture = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    for (const [relative, contents] of Object.entries(files)) {
      const file = path.join(root, relative);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, contents);
    }
    return root;
  });

const failure = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const root = yield* fixture(files);
    const error = yield* readPluginFolder(root).pipe(Effect.flip);
    assert.instanceOf(error, PluginManifestError);
    return { root, message: error.message, file: error.file };
  });

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | import("effect/Scope").Scope>,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const skill = (name: string, description = "Does a thing.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`;

const jokeFiles = {
  "plugin.json": json({
    $schema: pluginSchema,
    name: "joke",
    version: "0.1.0",
    description: "Tells a short programming joke.",
    extensions: { "work.fide": {} },
  }),
  ".claude-plugin/plugin.json": json({
    name: "joke",
    version: "0.1.0",
    description: "Tells a short programming joke.",
  }),
  "skills/tell/SKILL.md": skill("tell", "Tell one short programming joke."),
};

const diceFiles = {
  "plugin.json": json({
    $schema: pluginSchema,
    name: "dice",
    version: "0.1.0",
    description: "Rolls dice and flips coins.",
    extensions: {
      "work.fide": {
        inputs: {
          default_sides: {
            type: "number",
            title: "Default sides",
            description: "Number of sides a die has.",
            default: 6,
            min: 2,
            max: 1000,
          },
        },
        mcpServers: { dice: { env: { DICE_DEFAULT_SIDES: "${inputs.default_sides}" } } },
      },
    },
  }),
  "mcp.json": json({
    $schema: mcpSchema,
    mcpServers: {
      dice: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/servers/dice.mjs"] },
      coin: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/servers/coin.mjs"] },
    },
  }),
};

const excalidrawFiles = {
  "plugin.json": json({
    $schema: pluginSchema,
    name: "excalidraw",
    version: "0.1.0",
    extensions: {
      "work.fide": { mcpServers: { excalidraw: { tools: ["read_me", "create_view"] } } },
    },
  }),
  "mcp.json": json({
    $schema: mcpSchema,
    mcpServers: { excalidraw: { type: "streamable-http", url: "https://mcp.excalidraw.com/mcp" } },
  }),
};

it.effect("reads a skill-only Agent Plugins package", () =>
  run(
    Effect.gen(function* () {
      const root = yield* fixture(jokeFiles);
      const plugin = yield* readPluginFolder(root);
      assert.strictEqual(plugin.format, "agent-plugins");
      assert.strictEqual(plugin.name, "joke");
      assert.strictEqual(plugin.version, "0.1.0");
      assert.deepStrictEqual(
        plugin.skills.map(({ name, description }) => ({ name, description })),
        [{ name: "tell", description: "Tell one short programming joke." }],
      );
      assert.strictEqual(plugin.skills[0]?.file, `${root}/skills/tell/SKILL.md`);
      assert.deepStrictEqual(plugin.mcpServers, []);
      assert.strictEqual(plugin.executionTier, "no-local-code");
      assert.deepStrictEqual(plugin.skipped, []);
      assert.deepStrictEqual(plugin.warnings, []);
    }),
  ),
);

it.effect("reads stdio servers, inputs, and server env without expanding placeholders", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(yield* fixture(diceFiles));
      assert.deepStrictEqual(plugin.mcpServers, [
        {
          name: "dice",
          transport: "stdio",
          command: "node",
          args: ["${PLUGIN_ROOT}/servers/dice.mjs"],
          env: {},
        },
        {
          name: "coin",
          transport: "stdio",
          command: "node",
          args: ["${PLUGIN_ROOT}/servers/coin.mjs"],
          env: {},
        },
      ]);
      assert.strictEqual(plugin.inputs.default_sides?.default, 6);
      assert.deepStrictEqual(plugin.serverEnv, {
        dice: { DICE_DEFAULT_SIDES: "${inputs.default_sides}" },
      });
      assert.deepStrictEqual(plugin.toolPicks, {});
    }),
  ),
);

it.effect("reads a remote server and its tool picks", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(yield* fixture(excalidrawFiles));
      assert.deepStrictEqual(plugin.mcpServers, [
        {
          name: "excalidraw",
          transport: "streamable-http",
          url: "https://mcp.excalidraw.com/mcp",
          headers: {},
        },
      ]);
      assert.deepStrictEqual(plugin.toolPicks, { excalidraw: ["read_me", "create_view"] });
    }),
  ),
);

it.effect("prefers the Agent Plugins manifest over the Claude one and reports unknown fields", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ...jokeFiles,
          "plugin.json": json({ $schema: pluginSchema, name: "joke", flavor: "dry" }),
          ".claude-plugin/plugin.json": json({ name: "other" }),
        }),
      );
      assert.strictEqual(plugin.name, "joke");
      assert.strictEqual(plugin.format, "agent-plugins");
      assert.deepStrictEqual(plugin.warnings, ['plugin.json: ignored unknown field "flavor"']);
    }),
  ),
);

it.effect("reads a Claude-only plugin and lists what Fide will not run", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ".claude-plugin/plugin.json": json({
            name: "claude-thing",
            version: "1.2.0",
            description: "From Claude.",
            userConfig: { token: { type: "string", title: "Token", description: "API token." } },
            hooks: "./hooks/hooks.json",
          }),
          "skills/ask/SKILL.md": skill("ask"),
          ".mcp.json": json({
            mcpServers: {
              local: {
                command: "node",
                args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs"],
                env: { TOKEN: "${user_config.token}" },
              },
              hosted: { type: "http", url: "https://example.com/mcp" },
            },
          }),
          "hooks/hooks.json": json({ modules: [] }),
          "agents/helper.md": "agent",
        }),
      );
      assert.strictEqual(plugin.format, "claude");
      assert.deepStrictEqual(Object.keys(plugin.inputs), ["token"]);
      assert.deepStrictEqual(plugin.mcpServers, [
        {
          name: "local",
          transport: "stdio",
          command: "node",
          args: ["${PLUGIN_ROOT}/server.mjs"],
          env: { TOKEN: "${inputs.token}" },
        },
        {
          name: "hosted",
          transport: "streamable-http",
          url: "https://example.com/mcp",
          headers: {},
        },
      ]);
      assert.deepStrictEqual(
        plugin.skills.map((s) => s.name),
        ["ask"],
      );
      assert.deepStrictEqual(
        [...plugin.skipped].toSorted((a, b) => a.name.localeCompare(b.name)),
        [
          {
            kind: "unsupported-component",
            name: "agents/",
            reason: "Claude Code agents don't run in Fide",
          },
          {
            kind: "unsupported-component",
            name: "hooks in .claude-plugin/plugin.json",
            reason: "Claude Code hooks don't run in Fide",
          },
          {
            kind: "unsupported-component",
            name: "hooks/",
            reason: "Claude Code hooks don't run in Fide",
          },
          {
            kind: "unsupported-component",
            name: "hooks/hooks.json modules",
            reason: "Claude Code mods don't run in Fide",
          },
        ],
      );
    }),
  ),
);

it.effect("rejects an invalid name", () =>
  run(
    Effect.gen(function* () {
      const { root, message } = yield* failure({
        "plugin.json": json({ $schema: pluginSchema, name: "Bad--Name" }),
      });
      assert.include(message, `${root}/plugin.json`);
      assert.include(message, "name");
      assert.include(message, "Fix it");
    }),
  ),
);

it.effect("rejects a wrong $schema", () =>
  run(
    Effect.gen(function* () {
      const { root, message } = yield* failure({
        "plugin.json": json({
          $schema: "https://agent-plugins.org/schemas/2.0.0/plugin.schema.json",
          name: "x",
        }),
      });
      assert.include(message, `${root}/plugin.json`);
      assert.include(message, `$schema must be exactly "${pluginSchema}"`);
      assert.include(message, "set it to that URL");
    }),
  ),
);

it.effect("warns and skips MCP servers when mcp.json version differs from plugin.json", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ...excalidrawFiles,
          "skills/draw/SKILL.md": skill("draw"),
          "mcp.json": json({
            $schema: "https://agent-plugins.org/schemas/2.0.0/mcp.schema.json",
            mcpServers: {},
          }),
        }),
      );
      assert.deepStrictEqual(plugin.mcpServers, []);
      assert.deepStrictEqual(
        plugin.skills.map((s) => s.name),
        ["draw"],
      );
      assert.strictEqual(plugin.warnings.length, 1);
      assert.include(plugin.warnings[0], "version 2.0.0 differs from plugin.json (1.0.0)");
      assert.include(plugin.warnings[0], `set $schema to "${mcpSchema}"`);
    }),
  ),
);

it.effect("rejects a work.fide server that is not in mcp.json", () =>
  run(
    Effect.gen(function* () {
      const { root, message } = yield* failure({
        ...excalidrawFiles,
        "plugin.json": json({
          $schema: pluginSchema,
          name: "excalidraw",
          extensions: { "work.fide": { mcpServers: { ghost: { tools: ["a"] } } } },
        }),
      });
      assert.include(message, `${root}/plugin.json`);
      assert.include(message, "mcpServers.ghost names no server in mcp.json");
      assert.include(message, "it has excalidraw");
    }),
  ),
);

it.effect("rejects an undeclared ${inputs.X}", () =>
  run(
    Effect.gen(function* () {
      const { root, message } = yield* failure({
        ...diceFiles,
        "plugin.json": json({
          $schema: pluginSchema,
          name: "dice",
          extensions: {
            "work.fide": { mcpServers: { dice: { env: { SIDES: "${inputs.sides}" } } } },
          },
        }),
      });
      assert.include(message, `${root}/plugin.json`);
      assert.include(message, "${inputs.sides}");
      assert.include(message, 'no input "sides" is declared');
      assert.include(message, "add it to");
    }),
  ),
);

it.effect("warns and skips an Agent Plugins mcp.json server that references ${inputs.X}", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ...diceFiles,
          "mcp.json": json({
            $schema: mcpSchema,
            mcpServers: {
              dice: {
                type: "stdio",
                command: "node",
                args: ["${PLUGIN_ROOT}/servers/dice.mjs", "${inputs.default_sides}"],
              },
              coin: {
                type: "stdio",
                command: "node",
                args: ["${PLUGIN_ROOT}/servers/coin.mjs"],
              },
            },
          }),
        }),
      );
      assert.deepStrictEqual(
        plugin.mcpServers.map((s) => s.name),
        ["coin"],
      );
      assert.strictEqual(plugin.warnings.length, 1);
      assert.include(plugin.warnings[0], "mcp.json can't reference inputs");
      assert.include(plugin.warnings[0], 'extensions["work.fide"].mcpServers.dice.env');
    }),
  ),
);

it.effect("warns and skips a skill whose frontmatter name differs from its folder", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ...jokeFiles,
          "skills/tell/SKILL.md": skill("other"),
          "skills/valid/SKILL.md": skill("valid"),
        }),
      );
      assert.deepStrictEqual(
        plugin.skills.map((s) => s.name),
        ["valid"],
      );
      assert.strictEqual(plugin.warnings.length, 1);
      assert.include(plugin.warnings[0], "skills/tell/SKILL.md");
      assert.include(plugin.warnings[0], 'name "other" must match its folder "tell"');
      assert.include(plugin.warnings[0], "rename one");
    }),
  ),
);

it.effect("rejects a folder with no manifest", () =>
  run(
    Effect.gen(function* () {
      const { root, message, file } = yield* failure({ "README.md": "nothing here" });
      assert.strictEqual(file, root);
      assert.include(message, "neither plugin.json nor .claude-plugin/plugin.json");
      assert.include(message, "Add a plugin.json");
    }),
  ),
);

it.effect(
  "warns and skips a bare stdio command with spaces while allowing spaces in ./-relative paths",
  () =>
    run(
      Effect.gen(function* () {
        const plugin = yield* readPluginFolder(
          yield* fixture({
            ...diceFiles,
            "mcp.json": json({
              $schema: mcpSchema,
              mcpServers: {
                dice: { type: "stdio", command: "node server.mjs" },
                relative: { type: "stdio", command: "./bin/posix/probe token.sh" },
              },
            }),
          }),
        );
        assert.deepStrictEqual(
          plugin.mcpServers.map((s) => s.name),
          ["relative"],
        );
        assert.strictEqual(plugin.warnings.length, 1);
        assert.include(plugin.warnings[0], "single token");
        assert.include(plugin.warnings[0], 'Move arguments into "args"');
      }),
    ),
);

it.effect("warns and skips a plain-http remote server that is not loopback", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ...excalidrawFiles,
          "mcp.json": json({
            $schema: mcpSchema,
            mcpServers: {
              excalidraw: { type: "streamable-http", url: "http://example.com/mcp" },
            },
          }),
        }),
      );
      assert.deepStrictEqual(plugin.mcpServers, []);
      assert.strictEqual(plugin.warnings.length, 1);
      assert.include(plugin.warnings[0], "absolute https URL");
    }),
  ),
);

const siteUrlInput = {
  site_url: {
    type: "string",
    title: "Site URL",
    description: "Where the deployment lives.",
    required: true,
  },
  token: {
    type: "string",
    title: "Token",
    description: "Secret token.",
    sensitive: true,
  },
};

const remoteUrlFiles = (server: Record<string, unknown>, mcpServers?: Record<string, unknown>) => ({
  "plugin.json": json({
    $schema: pluginSchema,
    name: "itinerary",
    extensions: { "work.fide": { inputs: siteUrlInput, mcpServers: { api: server } } },
  }),
  "mcp.json": json({
    $schema: mcpSchema,
    mcpServers: mcpServers ?? {
      api: { type: "streamable-http", url: "https://default.example.com/mcp" },
    },
  }),
});

it.effect("reads a remote server url override that references an input", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture(remoteUrlFiles({ url: "${inputs.site_url}/mcp/itinerary" })),
      );
      assert.deepStrictEqual(plugin.serverUrls, { api: "${inputs.site_url}/mcp/itinerary" });
      assert.deepStrictEqual(plugin.mcpServers, [
        {
          name: "api",
          transport: "streamable-http",
          url: "https://default.example.com/mcp",
          headers: {},
        },
      ]);
    }),
  ),
);

it.effect("rejects a url override on a stdio server", () =>
  run(
    Effect.gen(function* () {
      const { root, message } = yield* failure(
        remoteUrlFiles(
          { url: "https://example.com/mcp" },
          { api: { type: "stdio", command: "node" } },
        ),
      );
      assert.include(message, `${root}/plugin.json`);
      assert.include(message, "mcpServers.api.url applies only to remote MCP servers, not stdio");
    }),
  ),
);

it.effect("rejects a url override that references an undeclared or sensitive input", () =>
  run(
    Effect.gen(function* () {
      const undeclared = yield* failure(remoteUrlFiles({ url: "${inputs.missing}/mcp" }));
      assert.include(undeclared.message, 'no input "missing" is declared');

      const sensitive = yield* failure(
        remoteUrlFiles({ url: "https://x.example.com/${inputs.token}" }),
      );
      assert.include(sensitive.message, `${sensitive.root}/plugin.json`);
      assert.include(
        sensitive.message,
        "mcpServers.api.url uses ${inputs.token}, which is sensitive",
      );
      assert.include(
        sensitive.message,
        "use a non-sensitive input here and send secrets in headers",
      );
    }),
  ),
);

it.effect(
  "rejects a url override that is not a string, is a plain http URL, or uses plugin paths",
  () =>
    run(
      Effect.gen(function* () {
        const notString = yield* failure(remoteUrlFiles({ url: 42 }));
        assert.include(notString.message, "url");
        assert.include(notString.message, "Fix it to match");

        const plainHttp = yield* failure(remoteUrlFiles({ url: "http://example.com/mcp" }));
        assert.include(plainHttp.message, "absolute https URL");

        const pluginRoot = yield* failure(remoteUrlFiles({ url: "${PLUGIN_ROOT}/mcp" }));
        assert.include(pluginRoot.message, "only expand in stdio");
      }),
    ),
);

it.effect(
  "warns and skips an input in an Agent Plugins mcp.json url and points to the override",
  () =>
    run(
      Effect.gen(function* () {
        const plugin = yield* readPluginFolder(
          yield* fixture(
            remoteUrlFiles(
              {},
              { api: { type: "streamable-http", url: "https://${inputs.site_url}/mcp" } },
            ),
          ),
        );
        assert.deepStrictEqual(plugin.mcpServers, []);
        assert.strictEqual(plugin.warnings.length, 1);
        assert.include(plugin.warnings[0], "mcp.json can't reference inputs");
        assert.include(plugin.warnings[0], "keep a plain default URL here");
        assert.include(plugin.warnings[0], 'extensions["work.fide"].mcpServers.api.url');
      }),
    ),
);

it.effect("still accepts inputs, sensitive or not, in a Claude .mcp.json url", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ".claude-plugin/plugin.json": json({
            name: "claude-url",
            userConfig: {
              host: { type: "string", title: "Host", description: "Host." },
              key: { type: "string", title: "Key", description: "Key.", sensitive: true },
            },
          }),
          ".mcp.json": json({
            mcpServers: {
              api: {
                type: "http",
                url: "https://${user_config.host}/mcp?key=${user_config.key}",
              },
            },
          }),
        }),
      );
      assert.deepStrictEqual(plugin.mcpServers, [
        {
          name: "api",
          transport: "streamable-http",
          url: "https://${inputs.host}/mcp?key=${inputs.key}",
          headers: {},
        },
      ]);
      assert.deepStrictEqual(plugin.serverUrls, {});
    }),
  ),
);

it.effect("reads sensitive inputs and remote server headers in the Fide extension", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          "plugin.json": json({
            $schema: pluginSchema,
            name: "remote-api",
            extensions: {
              "work.fide": {
                inputs: {
                  token: {
                    type: "string",
                    title: "API Token",
                    description: "Bearer token.",
                    required: true,
                    sensitive: true,
                  },
                },
                mcpServers: {
                  api: { headers: { Authorization: "Bearer ${inputs.token}" } },
                },
              },
            },
          }),
          "mcp.json": json({
            $schema: mcpSchema,
            mcpServers: {
              api: { type: "streamable-http", url: "https://api.example.com/mcp" },
            },
          }),
        }),
      );
      assert.strictEqual(plugin.inputs.token?.sensitive, true);
      assert.deepStrictEqual(plugin.serverHeaders, {
        api: { Authorization: "Bearer ${inputs.token}" },
      });

      const badHeaderPath = yield* failure({
        "plugin.json": json({
          $schema: pluginSchema,
          name: "remote-api",
          extensions: {
            "work.fide": {
              mcpServers: { api: { headers: { "X-Root": "${PLUGIN_ROOT}" } } },
            },
          },
        }),
        "mcp.json": json({
          $schema: mcpSchema,
          mcpServers: {
            api: { type: "streamable-http", url: "https://api.example.com/mcp" },
          },
        }),
      });
      assert.include(badHeaderPath.message, "only expand in stdio");

      const undeclaredHeader = yield* failure({
        "plugin.json": json({
          $schema: pluginSchema,
          name: "remote-api",
          extensions: {
            "work.fide": {
              mcpServers: { api: { headers: { Authorization: "Bearer ${inputs.missing}" } } },
            },
          },
        }),
        "mcp.json": json({
          $schema: mcpSchema,
          mcpServers: {
            api: { type: "streamable-http", url: "https://api.example.com/mcp" },
          },
        }),
      });
      assert.include(undeclaredHeader.message, 'no input "missing" is declared');

      const sensitiveNumber = yield* failure({
        "plugin.json": json({
          $schema: pluginSchema,
          name: "remote-api",
          extensions: {
            "work.fide": {
              inputs: {
                pin: { type: "number", title: "PIN", description: "A PIN.", sensitive: true },
              },
            },
          },
        }),
      });
      assert.include(sensitiveNumber.message, "only string inputs can be sensitive");
    }),
  ),
);

it.effect("warns and skips stdio command and cwd paths that climb out of their folder", () =>
  run(
    Effect.gen(function* () {
      const files = (server: Record<string, unknown>) => ({
        "plugin.json": JSON.stringify({ $schema: pluginSchema, name: "escape" }),
        "mcp.json": JSON.stringify({
          $schema: mcpSchema,
          mcpServers: { local: { type: "stdio", ...server } },
        }),
      });
      const command = yield* readPluginFolder(yield* fixture(files({ command: "./bin/../../sh" })));
      assert.deepStrictEqual(command.mcpServers, []);
      assert.include(command.warnings[0], "leads outside the plugin folder");

      const cwd = yield* readPluginFolder(
        yield* fixture(files({ command: "node", cwd: "${PLUGIN_ROOT}/../.." })),
      );
      assert.deepStrictEqual(cwd.mcpServers, []);
      assert.include(cwd.warnings[0], "leads outside its folder");

      const fine = yield* readPluginFolder(
        yield* fixture(files({ command: "./bin/../server", cwd: "${PLUGIN_DATA}/cache" })),
      );
      assert.strictEqual(fine.mcpServers.length, 1);
    }),
  ),
);

it.effect("lists Claude servers that rely on what Fide can't honor and doesn't run them", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ".claude-plugin/plugin.json": json({
            name: "claude-mixed",
            userConfig: {
              x: { type: "string", title: "X", description: "An option." },
              oauth_secret: {
                type: "string",
                title: "OAuth Secret",
                description: "Client secret.",
                sensitive: true,
              },
            },
          }),
          ".mcp.json": json({
            mcpServers: {
              ok: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/s.mjs", "${user_config.x}"] },
              signin: {
                type: "http",
                url: "https://example.com/mcp",
                oauth: {
                  clientId: "abc",
                  clientSecret: "${user_config.oauth_secret}",
                  scopes: "read write",
                  authServerMetadataUrl:
                    "https://auth.example.com/.well-known/openid-configuration",
                },
              },
              pinnedPort: {
                type: "http",
                url: "https://example.com/mcp",
                oauth: { clientId: "abc", callbackPort: 8080 },
              },
              helper: { type: "http", url: "https://example.com/mcp", headersHelper: "./token.sh" },
              envref: { command: "node", env: { KEY: "${API_KEY}", HOME_DIR: "${HOME:-/tmp}" } },
            },
          }),
        }),
      );
      assert.deepStrictEqual(
        plugin.mcpServers.map((server) => server.name),
        ["ok", "signin"],
      );
      assert.deepStrictEqual(plugin.serverAuth, {
        signin: {
          clientId: "abc",
          clientSecret: "${inputs.oauth_secret}",
          scopes: ["read", "write"],
          authServerMetadataUrl: "https://auth.example.com/.well-known/openid-configuration",
        },
      });
      assert.deepStrictEqual(plugin.skipped, [
        {
          kind: "mcp-server",
          name: "pinnedPort",
          reason: "uses oauth.callbackPort, which Fide can't honor",
        },
        {
          kind: "mcp-server",
          name: "helper",
          reason: "uses headersHelper, which Fide can't honor",
        },
        {
          kind: "mcp-server",
          name: "envref",
          reason: "uses ${API_KEY}, ${HOME:-/tmp}, which Fide can't honor",
        },
      ]);
    }),
  ),
);

it.effect("reads and validates work.fide remote server auth overrides", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          "plugin.json": json({
            $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            name: "oauth-ext",
            extensions: {
              "work.fide": {
                inputs: {
                  secret: {
                    type: "string",
                    title: "Client secret",
                    description: "Static client secret.",
                    sensitive: true,
                  },
                },
                mcpServers: {
                  api: {
                    auth: {
                      clientId: "static-id",
                      clientSecret: "${inputs.secret}",
                      scopes: ["tools:read", "tools:write"],
                      authServerMetadataUrl:
                        "https://auth.example.com/.well-known/oauth-authorization-server",
                    },
                  },
                },
              },
            },
          }),
          "mcp.json": json({
            $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
            mcpServers: {
              api: { type: "streamable-http", url: "https://mcp.example.com/mcp" },
            },
          }),
        }),
      );
      assert.deepStrictEqual(plugin.serverAuth, {
        api: {
          clientId: "static-id",
          clientSecret: "${inputs.secret}",
          scopes: ["tools:read", "tools:write"],
          authServerMetadataUrl: "https://auth.example.com/.well-known/oauth-authorization-server",
        },
      });

      const stdioAuthError = yield* Effect.flip(
        readPluginFolder(
          yield* fixture({
            "plugin.json": json({
              $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
              name: "stdio-auth",
              extensions: {
                "work.fide": {
                  mcpServers: { local: { auth: { clientId: "bad" } } },
                },
              },
            }),
            "mcp.json": json({
              $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
              mcpServers: { local: { type: "stdio", command: "node" } },
            }),
          }),
        ),
      );
      assert.include(stdioAuthError.message, "applies only to remote MCP servers");
    }),
  ),
);

it.effect("reads a Claude plugin's commands/ as skills and refuses a clash with skills/", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture({
          ".claude-plugin/plugin.json": json({ name: "claude-cmds" }),
          "skills/ask/SKILL.md": skill("ask"),
          "commands/review.md": "---\ndescription: Reviews the diff.\n---\n\nReview $ARGUMENTS.\n",
          "commands/plain.md": "\nSummarize the thread.\nMore detail.\n",
          "commands/nested/deep.md": "Nested.\n",
        }),
      );
      assert.deepStrictEqual(
        plugin.skills.map(({ name, description }) => ({ name, description })),
        [
          { name: "ask", description: "Does a thing." },
          { name: "plain", description: "Summarize the thread." },
          { name: "review", description: "Reviews the diff." },
        ],
      );
      assert.deepStrictEqual(plugin.skipped, [
        {
          kind: "unsupported-component",
          name: "commands/nested/",
          reason: "namespaced Claude Code commands aren't read",
        },
      ]);

      const clash = yield* failure({
        ".claude-plugin/plugin.json": json({ name: "claude-cmds" }),
        "skills/ask/SKILL.md": skill("ask"),
        "commands/ask.md": "Ask.\n",
      });
      assert.include(clash.message, "same name as skills/ask");
    }),
  ),
);

it.effect("reads choice and conditional inputs and rejects invalid options or when rules", () =>
  run(
    Effect.gen(function* () {
      const valid = yield* readPluginFolder(
        yield* fixture({
          "plugin.json": json({
            $schema: pluginSchema,
            name: "threebot",
            extensions: {
              "work.fide": {
                inputs: {
                  mode: {
                    type: "string",
                    title: "Mode",
                    description: "How Threebot runs.",
                    default: "managed",
                    options: [
                      {
                        value: "managed",
                        label: "Run Threebot here",
                        description: "Managed automatically on this environment.",
                      },
                      { value: "existing", label: "Connect to an existing Threebot" },
                    ],
                  },
                  gateway_url: {
                    type: "string",
                    title: "Gateway URL",
                    description: "Existing gateway URL.",
                    required: true,
                    when: { mode: "existing" },
                  },
                  password: {
                    type: "string",
                    title: "Password",
                    description: "Optional password.",
                    sensitive: true,
                    when: { mode: ["existing"] },
                  },
                },
              },
            },
          }),
        }),
      );
      assert.deepStrictEqual(valid.inputs.mode?.options, [
        {
          value: "managed",
          label: "Run Threebot here",
          description: "Managed automatically on this environment.",
        },
        { value: "existing", label: "Connect to an existing Threebot" },
      ]);
      assert.deepStrictEqual(valid.inputs.gateway_url?.when, { mode: "existing" });
      assert.deepStrictEqual(valid.inputs.password?.when, { mode: ["existing"] });

      const manifestWith = (inputs: Record<string, unknown>) => ({
        "plugin.json": json({
          $schema: pluginSchema,
          name: "bad-inputs",
          extensions: { "work.fide": { inputs } },
        }),
      });

      const sensitiveOptions = yield* failure(
        manifestWith({
          token: {
            type: "string",
            title: "Token",
            description: "Secret.",
            sensitive: true,
            options: [{ value: "a", label: "A" }],
          },
        }),
      );
      assert.include(sensitiveOptions.message, "cannot be both sensitive and use options");

      const nonStringOptions = yield* failure(
        manifestWith({
          count: {
            type: "number",
            title: "Count",
            description: "Count.",
            options: [{ value: "1", label: "One" }],
          },
        }),
      );
      assert.include(nonStringOptions.message, "only allowed on string inputs");

      const badDefault = yield* failure(
        manifestWith({
          mode: {
            type: "string",
            title: "Mode",
            description: "Mode.",
            default: "other",
            options: [{ value: "managed", label: "Managed" }],
          },
        }),
      );
      assert.include(badDefault.message, "not one of its options");

      const unknownWhen = yield* failure(
        manifestWith({
          url: {
            type: "string",
            title: "URL",
            description: "URL.",
            when: { missing: "x" },
          },
        }),
      );
      assert.include(unknownWhen.message, 'unknown input "missing"');

      const selfWhen = yield* failure(
        manifestWith({
          mode: {
            type: "string",
            title: "Mode",
            description: "Mode.",
            when: { mode: "a" },
          },
        }),
      );
      assert.include(selfWhen.message, "cannot reference itself");

      const cycleWhen = yield* failure(
        manifestWith({
          a: { type: "string", title: "A", description: "A.", when: { b: "x" } },
          b: { type: "string", title: "B", description: "B.", when: { a: "y" } },
        }),
      );
      assert.include(cycleWhen.message, "creates a cycle");

      const badWhenOption = yield* failure(
        manifestWith({
          mode: {
            type: "string",
            title: "Mode",
            description: "Mode.",
            options: [{ value: "managed", label: "Managed" }],
          },
          url: {
            type: "string",
            title: "URL",
            description: "URL.",
            when: { mode: "existing" },
          },
        }),
      );
      assert.include(badWhenOption.message, 'not one of "mode" options');
    }),
  ),
);

it.effect(
  "matches Agent Plugins 1.0.0 conformance rules for isolation, remote headers, and skills",
  () =>
    run(
      Effect.gen(function* () {
        // 1. Subdirectories under skills/ without SKILL.md are ignored silently; remote headers keep
        // ${PLUGIN_ROOT}/${PLUGIN_DATA} literal instead of failing validation.
        const core = yield* readPluginFolder(
          yield* fixture({
            "plugin.json": json({ $schema: pluginSchema, name: "conformance-core" }),
            "skills/alpha/SKILL.md": skill("alpha"),
            "skills/without-skill/README.md": "Not a skill.",
            "mcp.json": json({
              $schema: mcpSchema,
              mcpServers: {
                http: {
                  type: "streamable-http",
                  url: "http://127.0.0.1:43187/mcp?value=$LITERAL",
                  headers: {
                    "x-apc-fixture": "${PLUGIN_ROOT}|${PLUGIN_DATA}|fixture value",
                  },
                },
                spaced: {
                  type: "stdio",
                  command: "./bin/posix/probe token.sh",
                },
              },
            }),
          }),
        );
        assert.deepStrictEqual(
          core.skills.map((s) => s.name),
          ["alpha"],
        );
        assert.deepStrictEqual(
          core.mcpServers.map((s) => s.name),
          ["http", "spaced"],
        );
        assert.deepStrictEqual(core.warnings, []);

        // 2. Malformed mcp.json still loads valid skills with a warning.
        const invalidMcp = yield* readPluginFolder(
          yield* fixture({
            "plugin.json": json({ $schema: pluginSchema, name: "conformance-invalid-mcp" }),
            "skills/ok/SKILL.md": skill("ok"),
            "mcp.json":
              '{ "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", "mcpServers": }',
          }),
        );
        assert.deepStrictEqual(
          invalidMcp.skills.map((s) => s.name),
          ["ok"],
        );
        assert.deepStrictEqual(invalidMcp.mcpServers, []);
        assert.strictEqual(invalidMcp.warnings.length, 1);

        // 3. Invalid sibling servers (userinfo, fragment, non-loopback http, invalid/duplicate/CRLF
        // headers, missing type, unknown field, reserved env, invalid cwd) are skipped individually.
        const recovery = yield* readPluginFolder(
          yield* fixture({
            "plugin.json": json({ $schema: pluginSchema, name: "conformance-recovery" }),
            "mcp.json": json({
              $schema: mcpSchema,
              mcpServers: {
                valid: { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/dist/probe.mjs"] },
                missingType: { command: "node" },
                unknownField: { type: "stdio", command: "node", extra: true },
                reservedEnv: { type: "stdio", command: "node", env: { PLUGIN_ROOT: "/tmp" } },
                badCwd: { type: "stdio", command: "node", cwd: "." },
                nonLoopback: { type: "streamable-http", url: "http://0.0.0.0:43187/mcp" },
                userinfo: { type: "streamable-http", url: "http://u:p@127.0.0.1:43187/mcp" },
                fragment: { type: "streamable-http", url: "http://127.0.0.1:43187/mcp#frag" },
                badHeaderName: {
                  type: "streamable-http",
                  url: "http://127.0.0.1:43187/mcp",
                  headers: { "Bad Header": "value" },
                },
                crlfHeader: {
                  type: "streamable-http",
                  url: "http://127.0.0.1:43187/mcp",
                  headers: { "x-test": "a\r\nb" },
                },
                dupHeader: {
                  type: "streamable-http",
                  url: "http://127.0.0.1:43187/mcp",
                  headers: { "X-Dup": "1", "x-dup": "2" },
                },
              },
            }),
          }),
        );
        assert.deepStrictEqual(
          recovery.mcpServers.map((s) => s.name),
          ["valid"],
        );
        assert.strictEqual(recovery.warnings.length, 10);
        assert.strictEqual(
          recovery.skipped.filter((item) => item.kind === "mcp-server").length,
          10,
        );
      }),
    ),
);

it.effect("classifies executionTier as local-code for stdio servers or skill scripts", () =>
  run(
    Effect.gen(function* () {
      const remoteOnly = yield* readPluginFolder(yield* fixture(excalidrawFiles));
      assert.strictEqual(remoteOnly.executionTier, "no-local-code");

      const stdioPlugin = yield* readPluginFolder(yield* fixture(diceFiles));
      assert.strictEqual(stdioPlugin.executionTier, "local-code");

      const withScripts = yield* readPluginFolder(
        yield* fixture({
          ...jokeFiles,
          "skills/tell/scripts/helper.mjs": "console.log('hi');\n",
        }),
      );
      assert.strictEqual(withScripts.executionTier, "local-code");
    }),
  ),
);

const hookPlugin = (hooks: unknown, mcp: unknown = linearMcp) => ({
  "plugin.json": json({
    $schema: pluginSchema,
    name: "linear",
    extensions: { "work.fide": { mcpServers: { linear: { tools: ["get_issue"] } }, hooks } },
  }),
  "mcp.json": json({ $schema: mcpSchema, mcpServers: mcp }),
});
const linearMcp = {
  linear: { type: "streamable-http", url: "https://mcp.linear.app/mcp" },
};
const settledHook = {
  event: "thread.settled",
  server: "linear",
  tool: "save_comment",
  input: { issue: "${issues.linear.0.key}", body: "Done: ${reply.text}" },
};

it.effect("reads hooks, including a tool outside the server's picked tools", () =>
  run(
    Effect.gen(function* () {
      const hooks: FidePluginHook[] = [
        settledHook as FidePluginHook,
        {
          event: "turn.completed",
          server: "linear",
          tool: "log_turn",
          statuses: ["completed", "failed"],
          includeSubagents: true,
          input: { everything: "${event}", nested: { ids: ["${thread.id}", 7, true, null] } },
        },
        { event: "thread.created", server: "linear", tool: "log", input: { id: "${thread.id}" } },
        {
          event: "pull-request.changed",
          server: "linear",
          tool: "log",
          input: { url: "${pullRequest.url}", was: "${pullRequest.previousState}" },
        },
      ];
      const plugin = yield* readPluginFolder(yield* fixture(hookPlugin(hooks)));
      assert.deepStrictEqual(plugin.hooks, hooks);
      assert.deepStrictEqual(plugin.toolPicks, { linear: ["get_issue"] });
      assert.deepStrictEqual(plugin.warnings, []);
    }),
  ),
);

it.effect("reads no hooks from a plugin that declares none", () =>
  run(
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* readPluginFolder(yield* fixture(jokeFiles))).hooks, []);
      assert.deepStrictEqual((yield* readPluginFolder(yield* fixture(hookPlugin([])))).hooks, []);
    }),
  ),
);

const rejectedHook = (hook: unknown, expected: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { root, message } = yield* failure(hookPlugin([hook]));
    assert.include(message, `${root}/plugin.json`);
    for (const text of expected) assert.include(message, text);
  });

it.effect("rejects a hook that is not an object", () =>
  run(rejectedHook("thread.settled", ["hooks[0] must be an object"])),
);

it.effect("rejects hooks that are not a list", () =>
  run(
    Effect.gen(function* () {
      const { message } = yield* failure(hookPlugin({ event: "thread.settled" }));
      assert.include(message, "work.fide");
    }),
  ),
);

it.effect("rejects an unknown hook event and names the known ones", () =>
  run(
    rejectedHook({ ...settledHook, event: "run.completed" }, [
      'hooks[0].event "run.completed" is not a Fide event',
      "turn.completed, thread.created, thread.settled, pull-request.changed",
    ]),
  ),
);

it.effect("rejects a hook with no event", () =>
  run(rejectedHook({ server: "linear", tool: "t", input: {} }, ["hooks[0].event undefined"])),
);

it.effect("rejects a hook with a missing or empty server, tool, or input", () =>
  run(
    Effect.gen(function* () {
      yield* rejectedHook({ ...settledHook, server: undefined }, ["hooks[0]"]);
      yield* rejectedHook({ ...settledHook, server: "" }, ["hooks[0]"]);
      yield* rejectedHook({ ...settledHook, tool: undefined }, ["hooks[0]"]);
      yield* rejectedHook({ ...settledHook, tool: "" }, ["hooks[0]"]);
      yield* rejectedHook({ ...settledHook, input: undefined }, ["hooks[0]"]);
      yield* rejectedHook({ ...settledHook, input: ["${thread.id}"] }, ["hooks[0]"]);
    }),
  ),
);

it.effect("rejects a hook field Fide does not define", () =>
  run(rejectedHook({ ...settledHook, onFailure: "block" }, ["hooks[0]", "onFailure"])),
);

it.effect("rejects a hook server the plugin does not declare", () =>
  run(
    rejectedHook({ ...settledHook, server: "jira" }, [
      'hooks[0].server "jira" names no server in mcp.json',
      "it has linear",
    ]),
  ),
);

it.effect("rejects a hook server when mcp.json declares none", () =>
  run(
    Effect.gen(function* () {
      const { message } = yield* failure(hookPlugin([settledHook], {}));
      assert.include(message, "it has none");
    }),
  ),
);

it.effect("skips, with a warning, a hook whose server could not be read", () =>
  run(
    Effect.gen(function* () {
      const plugin = yield* readPluginFolder(
        yield* fixture(
          hookPlugin([settledHook], { linear: { type: "stdio", command: "two words" } }),
        ),
      );
      assert.deepStrictEqual(plugin.hooks, []);
      assert.isTrue(
        plugin.warnings.some((warning) => warning.includes("skipped thread.settled hook")),
      );
    }),
  ),
);

it.effect("rejects statuses and includeSubagents outside turn.completed", () =>
  run(
    Effect.gen(function* () {
      yield* rejectedHook({ ...settledHook, statuses: ["completed"] }, [
        "hooks[0].statuses applies only to turn.completed hooks, not thread.settled",
      ]);
      yield* rejectedHook(
        { ...settledHook, event: "pull-request.changed", input: {}, includeSubagents: true },
        ["hooks[0].includeSubagents applies only to turn.completed hooks"],
      );
    }),
  ),
);

const promptHook = {
  event: "prompt.submit" as const,
  server: "linear",
  tool: "check_prompt",
  input: { prompt: "${prompt.text}", guest: "${guest}" },
};

it.effect("reads prompt.submit hooks with and without onFailure", () =>
  run(
    Effect.gen(function* () {
      const hooks = [
        promptHook,
        { ...promptHook, onFailure: "block" as const },
        { ...promptHook, onFailure: "continue" as const },
      ];
      const plugin = yield* readPluginFolder(yield* fixture(hookPlugin(hooks)));
      assert.deepStrictEqual(plugin.hooks, hooks);
      assert.deepStrictEqual(plugin.warnings, []);
    }),
  ),
);

it.effect("rejects onFailure outside prompt.submit and unknown values", () =>
  run(
    Effect.gen(function* () {
      yield* rejectedHook({ ...settledHook, onFailure: "block" }, [
        "hooks[0].onFailure applies only to prompt.submit hooks, not thread.settled",
      ]);
      yield* rejectedHook({ ...promptHook, onFailure: "retry" }, ["hooks[0]"]);
      yield* rejectedHook({ ...promptHook, statuses: ["completed"] }, [
        "hooks[0].statuses applies only to turn.completed hooks, not prompt.submit",
      ]);
    }),
  ),
);

it.effect("rejects a prompt.submit placeholder from another event's payload", () =>
  run(
    rejectedHook({ ...promptHook, input: { text: "${reply.text}" } }, [
      "${reply.text} is not in the prompt.submit payload",
    ]),
  ),
);

it.effect("rejects unusable turn.completed statuses", () =>
  run(
    Effect.gen(function* () {
      const turn = { ...settledHook, event: "turn.completed", input: {} };
      yield* rejectedHook({ ...turn, statuses: [] }, ["hooks[0].statuses must list at least one"]);
      yield* rejectedHook({ ...turn, statuses: ["failed", "failed"] }, ["lists a status twice"]);
      yield* rejectedHook({ ...turn, statuses: ["running"] }, ["hooks[0]"]);
      yield* rejectedHook({ ...turn, includeSubagents: "yes" }, ["hooks[0]"]);
    }),
  ),
);

it.effect("rejects a placeholder outside the event's payload", () =>
  run(
    Effect.gen(function* () {
      yield* rejectedHook({ ...settledHook, input: { x: "${inputs.TOKEN}" } }, [
        "hooks[0].input.x:",
        "${inputs.TOKEN} is not in the thread.settled payload",
      ]);
      yield* rejectedHook({ ...settledHook, input: { x: "${thread.nope}" } }, [
        "${thread.nope} is not in the thread.settled payload",
      ]);
      // A field of another event's payload.
      yield* rejectedHook({ ...settledHook, input: { x: "${turn.status}" } }, [
        "${turn.status} is not in the thread.settled payload",
      ]);
      yield* rejectedHook(
        { ...settledHook, event: "thread.created", input: { x: "${reply.text}" } },
        ["${reply.text} is not in the thread.created payload"],
      );
      yield* rejectedHook({ ...settledHook, input: { x: "${thread.id.length}" } }, [
        "${thread.id.length} is not in the thread.settled payload",
      ]);
      yield* rejectedHook({ ...settledHook, input: { x: "${issues.linear.first.key}" } }, [
        "is not in the thread.settled payload",
      ]);
      yield* rejectedHook({ ...settledHook, input: { x: "${event.thread.id}" } }, [
        "${event.thread.id} is not in the thread.settled payload",
      ]);
    }),
  ),
);

it.effect("rejects a placeholder in a nested template value", () =>
  run(
    rejectedHook({ ...settledHook, input: { a: { b: ["ok ${thread.id}", "${nope}"] } } }, [
      "hooks[0].input.a.b[1]:",
      "${nope} is not in the thread.settled payload",
    ]),
  ),
);

it.effect("rejects a malformed placeholder", () =>
  run(
    Effect.gen(function* () {
      yield* rejectedHook({ ...settledHook, input: { x: "${}" } }, ["${} is not a path"]);
      yield* rejectedHook({ ...settledHook, input: { x: "${thread id}" } }, ["is not a path"]);
      yield* rejectedHook({ ...settledHook, input: { x: "${thread.id" } }, ["unterminated ${"]);
    }),
  ),
);

it("reports hook tools a connected server does not offer", () => {
  const hooks = [
    { ...settledHook, input: {} },
    { ...settledHook, tool: "get_issue", input: {} },
    { ...settledHook, server: "offline", tool: "anything", input: {} },
  ] as const;
  const problems = hookToolProblems(
    hooks as never,
    new Map([["linear", new Set(["get_issue", "list_issues"])]]),
  );
  assert.strictEqual(problems.length, 1);
  assert.include(problems[0], 'thread.settled hook calls tool "save_comment"');
  assert.include(problems[0], 'server "linear" offers get_issue, list_issues');
  assert.deepStrictEqual(hookToolProblems(hooks as never, new Map()), []);
  assert.include(
    hookToolProblems(hooks as never, new Map([["linear", new Set<string>()]]))[0],
    "offers no tools",
  );
});

const viewFiles = (views: readonly unknown[]) => ({
  "plugin.json": json({
    $schema: pluginSchema,
    name: "board",
    extensions: { "work.fide": { views } },
  }),
  "views/index.html": "<p>Board</p>",
});
const board = { id: "tasks", title: "Tasks", source: { entry: "views/index.html" } };
it.effect("loads a bundled view without installing an MCP server", () =>
  run(
    Effect.gen(function* () {
      const folder = yield* fixture(viewFiles([board]));
      const definition = yield* readPluginFolder(folder);
      assert.deepEqual(definition.views, [board]);
      assert.deepEqual(definition.mcpServers, []);
    }),
  ),
);
it.effect("rejects invalid or ambiguous view declarations", () =>
  run(
    Effect.gen(function* () {
      for (const views of [
        [board, board],
        ...[
          "views/../a.html",
          "/views/index.html",
          "views/missing.html",
          "views/%2e%2e/x.html",
        ].map((entry) => [{ ...board, source: { entry } }]),
        [{ ...board, source: { server: "missing", resourceUri: "ui://a" } }],
        [{ ...board, actions: ["admin"] }],
        [{ ...board, csp: { connectDomains: ["https://host/path"] } }],
        [{ ...board, openingTool: { name: "delete", arguments: {} } }],
      ]) {
        const result = yield* failure(viewFiles(views));
        assert.include(result.message, "views");
      }
    }),
  ),
);
