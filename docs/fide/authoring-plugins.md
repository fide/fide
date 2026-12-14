# Authoring plugins

<p class="text-sm text-muted-foreground">Build portable [Agent Plugins 1.0.0](https://agent-plugins.org) packages with skills, MCP servers, settings, secrets, OAuth, and hooks for Fide.</p>

Fide plugins use the open [Agent Plugins 1.0.0](https://agent-plugins.org) format (`plugin.json`, `mcp.json`, and `skills/`) with optional Fide-specific settings under `extensions["work.fide"]`. Other Agent Plugins clients ignore `extensions["work.fide"]`, so one package works across tools.

## Start from examples or use `plugin-author`

Browse the MIT-licensed [example plugins](https://github.com/ChrisLally/fide-plugins) for working references:

- [`joke`](https://github.com/ChrisLally/fide-plugins/tree/main/joke) — skill-only plugin (`SKILL.md`, no local code).
- [`dice`](https://github.com/ChrisLally/fide-plugins/tree/main/dice) — bundled local stdio MCP servers with typed `inputs`.
- [`excalidraw`](https://github.com/ChrisLally/fide-plugins/tree/main/excalidraw) — remote `streamable-http` MCP server with a default tool allowlist.
- [`linear`](https://github.com/ChrisLally/fide-plugins/tree/main/linear) — remote OAuth MCP server paired with a `thread.settled` hook.
- [`plugin-author`](https://github.com/ChrisLally/fide-plugins/tree/main/plugin-author) — authoring skill plus a zero-dependency `validate-plugin.mjs` script so you or your coding agent can build and validate plugins locally in milliseconds.

If you only need agent instructions without an MCP server, structured settings, or hooks, a standalone skill in **Settings → Tools** is usually simpler. Use a plugin when bundling MCP servers, typed settings/secrets/OAuth, hooks, or a multi-skill package teams install together.

## Package layout

```text
<plugin-name>/
├── plugin.json                # Required: Agent Plugins 1.0.0 manifest (+ optional extensions["work.fide"])
├── mcp.json                   # Optional: stdio or remote streamable-http MCP servers
├── skills/                    # Optional: Agent Skills folders
│   └── <skill-name>/
│       ├── SKILL.md           # Frontmatter `name` must match `<skill-name>`
│       ├── references/        # Optional reference files read on demand
│       ├── scripts/           # Optional helper scripts
│       └── assets/            # Optional templates or static files
└── servers/                   # Optional: local stdio MCP servers referenced via ${PLUGIN_ROOT}
```

Subdirectories under `skills/` without a `SKILL.md` are ignored. Plugins with a `stdio` MCP server or files under `skills/<name>/scripts/` are labeled **Runs local code** during install review; plugins with only remote MCP servers and prompt skills are labeled **No local code**.

## `plugin.json`

Required fields:

- `$schema`: must be `"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"`.
- `name`: 1–64 lowercase letters, digits, `.`, or `-`, starting and ending with a letter or digit, with no `--` or `..`.

Optional standard fields: `version` (semver), `description`, `author` (`{ name, email, url }`), `homepage`, `repository`, `license`, `keywords`, and `extensions`.

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "One-sentence summary of what the plugin adds.",
  "extensions": {
    "work.fide": {
      "inputs": {
        "api_key": {
          "type": "string",
          "title": "API key",
          "description": "Stored in the environment secret store and sent as a Bearer token.",
          "required": true,
          "sensitive": true
        }
      },
      "mcpServers": {
        "api": {
          "headers": {
            "Authorization": "Bearer ${inputs.api_key}"
          },
          "tools": ["search", "create_item"]
        }
      }
    }
  }
}
```

## Fide extension (`extensions["work.fide"]`)

The versioned JSON Schema for `extensions["work.fide"]` is published at [extension.schema.json](https://fide.work/docs/schemas/work.fide/1.0.0/extension.schema.json). Keep `mcp.json` portable across Agent Plugins clients and place Fide-specific settings, overrides, OAuth hints, and hooks here.

### `inputs`

Each key under `inputs` must be an identifier (`/^[A-Za-z_][A-Za-z0-9_]*$/`). Every input declares:

- `type`: `"string"`, `"number"`, or `"boolean"`.
- `title` and `description`: labels shown in **Settings → Tools**.
- `required`: optional boolean.
- `default`: optional default matching `type` (must match an `options` value when `options` is set).
- `sensitive`: optional boolean (`type: "string"` only; cannot be combined with `options`). Stored per environment in Fide's secret store and never returned to clients.
- `min` / `max`: optional numeric bounds (`type: "number"` only).
- `options`: optional non-empty array of `{ value, label, description? }` (`type: "string"`, non-sensitive only).
- `when`: optional conditional visibility map (`{ other_input: "val" }` or `{ other_input: ["val1", "val2"] }`). Controlling inputs must be declared, non-sensitive, and acyclic. Hidden inputs are omitted when expanding server configuration.

### `mcpServers.<name>`

Each key must match a server name declared in `mcp.json`:

- `env`: extra environment variables for `stdio` servers. Values may reference `${inputs.<key>}`, `${PLUGIN_ROOT}`, and `${PLUGIN_DATA}`.
- `headers`: extra HTTP headers for remote servers. Values may reference `${inputs.<key>}` (do not use `${PLUGIN_ROOT}` or `${PLUGIN_DATA}`).
- `url`: remote URL override replacing the plain default URL in `mcp.json`. May reference non-sensitive `${inputs.<key>}` only—never put sensitive inputs in URLs.
- `tools`: optional allowlist of MCP tool names exposed to agents. Omit to expose all tools from that server.
- `auth`: optional OAuth metadata for remote servers (`clientId`, `clientSecret`, `scopes`, `authServerMetadataUrl`). Omit when standard RFC 9728/8414 discovery and dynamic client registration apply.

### `views`

A view opens in a thread tab independently of a tool result. Start with a self-contained HTML file at `views/index.html`. Include scripts and styles inline. A bundled view can omit `mcp.json` entirely, or declare external connection dependencies under `extensions["work.fide"].connections` (with `id`, optional `suggestedServer`, and required/optional `tools` + expected `inputSchema`) so users can bind the view or hooks to an existing standalone MCP connection (such as Linear) even when agents have that server turned off.

For React and Vite, see the [Dice plugin](https://github.com/ChrisLally/fide-plugins/tree/main/dice). Keep your package manifest, lockfile, source and Vite config inside the plugin folder so someone can rebuild it independently. Add `vite-plugin-singlefile` as a development dependency and use a dedicated output directory.

```ts
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [viteSingleFile()],
  publicDir: false,
  build: { outDir: "views" },
});
```

Run `pnpm build` with a `build` script of `vite build`. Check that the result is one self-contained document, including fonts and images. Vite clears the output folder during a build. Ship `views/index.html` with `plugin.json` and leave out `node_modules`. Including editable source and an `AGENTS.md` with rebuild instructions (including an `npx pnpm@<version>` fallback when `pnpm` is not installed) lets users customize the view with an agent beside the open tab while Fide reloads the rebuilt HTML. Fide opens the published HTML without running a package install or build.

This example goes under `extensions["work.fide"]`. It calls two servers declared in the Dice plugin’s `mcp.json`.

```json
{
  "views": [
    {
      "id": "roller",
      "title": "Dice & coins",
      "source": { "entry": "views/index.html" },
      "tools": [
        { "connection": "dice", "name": "roll" },
        { "connection": "coin", "name": "flip" }
      ]
    }
  ]
}
```

For an MCP App served by your own server, use `"source": { "server": "board", "resourceUri": "ui://board/tasks" }` and declare `board` in `mcp.json`. Return the HTML as a text resource with MIME type `text/html;profile=mcp-app`. Keep either kind of document below 2 MiB. Fide sandboxes scripts and blocks external resources and network requests by default. If needed, declare HTTPS origins in `csp.resourceDomains` for scripts and assets or `csp.connectDomains` for requests. Fide lists those origins in the project’s view permissions.

- Use the MCP Apps initialization handshake. Apply `hostContext.styles.variables` and handle `ui/notifications/host-context-changed` for live theme and size changes.
- Request each tool by its exact name, unique within the view. Omit `plugin` for your own server. A separate plugin can reuse the same roll tool with `{"plugin":"dice","connection":"dice","name":"roll"}` when both plugins are enabled in the same project. Required tools must be available when the view opens. Add `"optional": true` to handle a missing tool in your UI when called. After project approval, `tools/call` runs without a per-call prompt. Show the user what each control does. Changing the declared tools or their connections requires fresh approval.
- If a view needs initial data, declare an `openingTool` such as `{"name":"list_issues","arguments":{"limit":25}}`. Fide asks before each call, including after restoring a tab, and sends the input and result through MCP Apps. For variable inputs, omit `openingTool`, render a form and call the tool after the user fills it in.
- Request `thread.create` to offer a new thread draft with a text `ui/message` from the user role. The user decides whether to send it.
- To send text to the current thread, declare `thread.send` and include `"_meta": {"work.fide/action": "thread.send"}` in the `ui/message` params. Fide shows the message for confirmation before queuing it. Without that field the request asks for a new draft.
- To open an existing thread, declare `thread.open` and pass its hosted thread link to `ui/open-link`. The destination must belong to this project and environment.
- Request `context` for the current environment, project and thread IDs, working directory and branch. Request `thread.status` for the latest run status. Watch the `fide` field on host context updates. Values can arrive after initialization.

### `hooks`

Hooks call one of the plugin's MCP tools when a Fide event fires. Users review and approve hooks before they run, and any manifest change to hooks pauses them until re-approved.

Each entry in `extensions["work.fide"].hooks` has:

- `event`: one of `thread.created`, `turn.completed`, `thread.settled`, `pull-request.changed`, or `prompt.submit`.
- `server`: MCP server name declared in `mcp.json`.
- `tool`: MCP tool name on that server (it does not need to be listed in `mcpServers.<name>.tools`).
- `input`: JSON object passed to the MCP tool. Strings may reference `${event}` (the full JSON payload) or dotted payload paths such as `${reply.text}`, `${thread.title}`, `${issues.linear.0.key}`, or `${pullRequest.url}`. A string containing a single placeholder becomes that JSON value; placeholders inside longer strings are interpolated as text. If any referenced path is missing or `null`, the hook is skipped cleanly without error.
- `statuses` (`turn.completed` only): non-empty list of `"completed"`, `"failed"`, `"interrupted"`, or `"cancelled"`. Defaults to `["completed"]`.
- `includeSubagents` (`turn.completed` only): whether delegated subagent runs trigger the hook. Defaults to `false`.
- `onFailure` (`prompt.submit` only): `"continue"` (default, send the prompt anyway) or `"block"` (refuse the prompt) when the hook fails, times out, returns malformed JSON, or its server is disconnected.

Common payload fields across all events include `eventId`, `occurredAt`, `thread` (`id`, `title`, `parentThreadId`, `isSubagent`, `branch`), `project` (`id`, `title`), `provider` (`driver`, `instanceId`, `model`), `issues` (grouped by tracker such as `linear`, `github`, `jira`), and `pullRequests`. Event-specific fields add:

- `turn.completed`: `turn` (`id`, `status`, `completedAt`) and `reply` (`text`, `truncated`).
- `thread.settled`: `settledAt` and `reply` (`text`, `truncated`).
- `pull-request.changed`: `pullRequest` (`url`, `repository`, `number`, `title`, `state`, `previousState`, `isDraft`).
- `prompt.submit`: `prompt` (`text`, `truncated`) and `guest` (boolean).

For `prompt.submit`, all matching hooks run in parallel under a 30-second deadline. The tool's text output controls dispatch:

- Empty text: allow the prompt unchanged.
- Plain text (not starting with `{` or `[`) or JSON `{"additionalContext": "..."}`: append context to the prompt (capped at 8,000 characters per plugin and 16,000 total).
- JSON `{"decision": "block", "reason": "..."}`: refuse the prompt and show the reason to the sender.

## `mcp.json`

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "local": {
      "type": "stdio",
      "command": "node",
      "args": ["${PLUGIN_ROOT}/servers/server.mjs"],
      "cwd": "${PLUGIN_ROOT}"
    },
    "api": {
      "type": "streamable-http",
      "url": "https://api.example.com/mcp"
    }
  }
}
```

Rules enforced by Fide:

- `$schema` must be `"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`, with only `$schema` and `mcpServers` at the top level.
- Never put `${inputs.*}` in `mcp.json`—keep a plain default in `mcp.json` and place input templates in `extensions["work.fide"].mcpServers.<name>`.
- **Stdio servers:** `command` must be a bare executable name or a `./`-relative path inside the plugin folder (move arguments into `args`). `cwd`, if set, must start with `./`, `${PLUGIN_ROOT}`, or `${PLUGIN_DATA}` and stay inside its folder. Do not set `PLUGIN_ROOT` or `PLUGIN_DATA` in `env`; Fide supplies both.
- **Remote servers:** use `"type": "streamable-http"` (legacy `"sse"` is skipped). `url` must be `https://` (or `http://` for loopback `localhost`, `127.x.x.x`, `[::1]`) with no `user:pass@` userinfo and no `#fragment`. Header names must be valid HTTP tokens with no case-insensitive duplicates, and values must not contain line breaks or NUL bytes.

## `skills/<name>/SKILL.md`

Each skill lives in `skills/<name>/SKILL.md` with YAML frontmatter:

```markdown
---
name: tell
description: Tell one short programming joke.
---

Instructions for the agent...
```

- `name` must match the folder name `<name>`.
- `description` must be non-empty (providers with automatic skill discovery read this summary).
- Reference sibling files under `references/`, `scripts/`, or `assets/` by paths relative to the skill folder.

## Dual-manifest and Claude Code compatibility

- **Dual-manifest package:** To publish one folder that installs cleanly in both Agent Plugins clients (including Fide) and Claude Code, share the `skills/` folder at the root and keep `.claude-plugin/plugin.json` (and `.mcp.json` if needed) beside root `plugin.json` and `mcp.json`. Fide prefers root `plugin.json` + `mcp.json` when both exist.
- **Claude-only plugins:** When a folder has `.claude-plugin/plugin.json` without a root `plugin.json`, Fide reads `skills/`, flat `commands/*.md`, `userConfig`, and `.mcp.json` (mapping `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, and `${user_config.*}`). Unsupported Claude-only components (`hooks/`, `agents/`, `output-styles/`, `monitors/`, `bin/`, `.lsp.json`) are listed during install review without failing the install.

## Publish and validate

1. Validate locally with `validate-plugin.mjs` from [`plugin-author`](https://github.com/ChrisLally/fide-plugins/tree/main/plugin-author) (`node validate-plugin.mjs --strict <plugin-dir>`).
2. Share a single plugin by pushing its folder to GitHub (public or private) and installing from its GitHub folder URL in **Settings → Tools → Plugins → Install a plugin**.
3. Share multiple plugins from one repository by adding a root `marketplace.json` listing each plugin folder (see [`ChrisLally/fide-plugins/marketplace.json`](https://github.com/ChrisLally/fide-plugins/blob/main/marketplace.json)); pasting the repo URL loads the whole catalog.

See [Plugins](./plugins.md) for installing, configuring secrets, approving hooks, and managing plugins per environment.
