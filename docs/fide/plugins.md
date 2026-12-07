# Plugins

<p class="text-sm text-muted-foreground">Requires a Fide server. Environments running T3 Code can’t install plugins.</p>

Plugins add skills and MCP tools your agents can use. You install a plugin on an environment and choose which projects there can use it. Fide supports the [Agent Plugins](https://agent-plugins.org) format (with optional Fide extension settings) and also reads skills, commands, and MCP servers from Claude Code plugins.

## Install a plugin

1. Open **Settings → Tools** in Fide (on the **Plugins** tab) and select **Install a plugin**.
2. If more than one connected environment is in scope (for example under **All environments**), choose which environment or environments to install on and select **Next**.
3. Paste a GitHub folder URL—or, when installing on a single environment, choose a folder on that environment. For remote environments, a local folder must live on that remote machine; for private GitHub repos, each environment fetches using its own GitHub access.
4. Select **Next**, review the execution tier (**No local code** vs. **Runs local code**), the skills and MCP servers the plugin adds, and any skipped components, pick the projects that should start with it enabled, and select **Install**.

> An agent in a thread with full access can also list, install, turn on or off, and remove plugins for you. Agents never handle secrets: a plugin that needs one installs without it, and its tools report the missing value until you save it in **Settings → Tools**.

## Configure a plugin's settings and secrets

Some plugins ask for settings, such as a mode choice or an API key, when you install them. To change them later—or inspect the plugin's MCP servers, toggle individual tools on or off, override tool descriptions, try a tool live, and read its skills and source files—open **Settings → Tools** and select the plugin under its environment (or choose the plugin and environment in the top bar: **Applying settings for … on …**).

- **Secrets:** Secret fields are stored only on that environment and are never shown again. Leave a field blank to keep the saved value, or type a new one to replace it.
- **Conditional fields:** If changing a choice hides fields that already have saved values or secrets, Fide asks whether to clear or keep them. Hidden settings are not sent to MCP servers.
- **Per-environment settings:** Each environment keeps its own settings, so installing on several environments at once saves what you entered on each of them.
- **Trust boundary:** Remote plugins receive the secrets you configure for them. Plugins that run a local server on an environment execute with that environment's user access, so install only plugins you trust. Fide doesn't give saved secrets to agents, but an agent that can run commands on that environment can read files there, including saved secrets.

### One version per environment

- Each environment installs one version of a plugin, and every project that enables it shares that version and the environment's saved settings.
- If a project needs a configuration the plugin does not offer, turn the plugin off for that project and configure a standalone MCP server instead.
- Turning off a plugin removes both its MCP tools and its skills from that project.

## Standalone MCP servers and skills

Manage standalone MCP servers and discovered skills from the **MCP servers** and **Skills** tabs in **Settings → Tools**, at either environment or project scope. Standalone servers can be edited in **Form** or **JSON** mode (saved secrets stay redacted as `"<stored secret>"` placeholders so switching modes never clears them). You can create, edit, and delete personal or project skills, inspect skill files with rendered Markdown preview, inspect or try tools on standalone, plugin-provided, and provider-native MCP servers, and move, copy, or remove servers configured in provider files (`~/.claude.json`, `.mcp.json`, `~/.codex/config.toml`, `opencode.json`, `.cursor/mcp.json`, Kiro, Pi, Antigravity, fx) without leaving **Tools**. When a provider config file is malformed, an MCP server fails, or you want an agent to edit a skill or plugin file, **Fix with agent** / **Edit with agent** opens a draft thread on that environment with a prefilled, secret-free prompt. The **MCP servers** and **Skills** tabs also list plugin-provided items with **Manage** links straight to the plugin's detail view.

If a standalone server and an enabled plugin share a configured endpoint, Fide flags the match on **Settings → Tools** (linking to the owning plugin) and shows a warning in the thread. Both stay active so you can keep two accounts on the same service. Changes to standalone servers and skills take effect in new provider sessions.

## Using a plugin in threads

Turning a plugin on or off takes effect on the next turn in that project—you do not need to start a new thread.

- **Skills:** Start a message with `/<plugin>:<skill>` (for example `/joke:tell`) to run a skill directly, or ask in plain language when your provider supports automatic skill discovery.
- **Tools:** Enabled plugin tools are served through Fide's MCP server as `<plugin>__<tool>` (for example `dice__roll` or `excalidraw__create_view`) and follow your provider's normal tool approval rules.

### Provider differences

- **Automatic skill and tool discovery:** Claude, Codex, and ACP providers (such as Antigravity and Kiro) receive a compact listing of the project's enabled plugin skills and tools automatically. Cursor, OpenCode, and Pi do not receive that listing, so start your message with `/<plugin>:<skill>` to invoke a plugin skill there.
- **Claude Code plugins:** Fide serves a Claude Code plugin's skills, `commands/`, and MCP servers to every provider. Its hooks, agents, and other Claude Code features run only in Claude threads, and only when the plugin is installed in Claude Code itself (install review lists what Fide won't run). If a Claude thread loads a plugin with the same name from both Claude Code and Fide, Fide shows a notice so you can turn one copy off.
- **Inline views (MCP Apps):** Interactive plugin views such as Excalidraw render inline in **Claude** and **Codex** threads. Other providers still run the tool and return its text result without rendering the inline view.

## Turn a plugin off or remove it

In **Settings → Tools** (on the **Plugins** tab), choose the plugin and environment (from the overview list or the top bar) and use the switch next to a project to turn the plugin on or off for that project. Select **Remove** to uninstall it from that environment and disable it for all projects there.
