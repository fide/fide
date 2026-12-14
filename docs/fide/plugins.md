# Plugins

<p class="text-sm text-muted-foreground">Requires a Fide server. Environments running T3 Code can’t install plugins.</p>

Plugins add skills and MCP tools your agents can use. You install a plugin on an environment and choose which projects there can use it. Fide supports the [Agent Plugins](https://agent-plugins.org) format (with optional Fide extension settings) and also reads skills, commands, and MCP servers from Claude Code plugins.

## Install a plugin

1. Open **Settings → Tools** in Fide (on the **Plugins** tab)—or open **Tools** in a thread's right panel—and select **Install a plugin**.
2. Choose the target environment and select **Next**.
3. Choose a source (GitHub is selected by default; **Browse example plugins** loads the [example plugins](https://github.com/ChrisLally/fide-plugins) catalog in one click): paste a GitHub plugin folder URL, paste a GitHub repository URL (or pick a local folder) containing `marketplace.json`, `.claude-plugin/marketplace.json`, or `.cursor-plugin/marketplace.json` to pick from its plugins, pick a local plugin folder on that environment, or copy an installed plugin or folder from another connected environment. When copying from another environment, Fide transfers a portable bundle and pre-fills non-secret settings—secrets are never copied and must be saved on the destination. For private GitHub repos, the environment fetches using its own GitHub access.
4. Select **Next**, review the execution tier (**No local code** vs. **Runs local code**), the skills, MCP servers, view permissions and any declared hooks the plugin adds, and any skipped components, pick the projects that should start with it enabled, and select **Install**.

> An agent in a thread with full access can also list, install, turn on or off, and remove plugins for you. Agents never handle secrets: a plugin that needs one installs without it, and its tools report the missing value until you save it in **Settings → Tools**.

## Configure a plugin's settings and secrets

Some plugins ask for settings, such as a mode choice or an API key, when you install them. To change them later—or inspect the plugin's MCP servers, toggle individual tools on or off, override tool descriptions, try a tool live, and read its skills and source files—open **Settings → Tools** and select the plugin. Its dialog opens directly on **Overview** (with **Projects**, **Settings**, **Source**, **Clone to another environment…**, and **Remove**), with focused tabs across the top for **MCP servers**, **Skills**, **Hooks**, and **Files** when present.

- **Secrets:** Secret fields are stored only on that environment and are never shown again. Leave a field blank to keep the saved value, or type a new one to replace it.
- **Conditional fields:** If changing a choice hides fields that already have saved values or secrets, Fide asks whether to clear or keep them. Hidden settings are not sent to MCP servers.
- **Per-environment installs & cloning:** Each environment owns its own install and settings. To copy a plugin (including local edits, non-secret settings, and tool overrides) to another connected environment, select **Clone to another environment…** under **Overview → Source**. Secrets stay on the original environment and are left blank for the destination.
- **Trust boundary:** Remote plugins receive the secrets you configure for them. Plugins that run a local server on an environment execute with that environment's user access, so install only plugins you trust. Fide doesn't give saved secrets to agents, but an agent that can run commands on that environment can read files there, including saved secrets. On **Shared** environments, use team credentials and keep private accounts on a separate **Personal** environment; rotate exposed credentials at the issuing service if someone loses access.

### One version per environment

- Each environment installs one version of a plugin, and every project that enables it shares that version and the environment's saved settings.
- If a project needs a configuration the plugin does not offer, turn the plugin off for that project and configure a standalone MCP server instead.
- Turning off a plugin removes both its MCP tools and its skills from that project.

## Open a plugin view

In a saved thread on the web or desktop, select a view below **Tools** in the empty surface panel or its **+** menu. You can also search the command palette for the view title. The plugin must be enabled for that thread’s project. Resize, expand or close its tab like any other surface. Fide remembers open tabs separately for each thread on this device.

For example, enable **Dice** in a project on an environment with Node.js. Open **Dice & coins**, choose a count and select **Roll dice** or **Flip coins**. Each click runs the selected tool without a separate approval. Leave **Sides per die** on **Plugin default** to use the setting from Dice.

Review **View permissions** when you install a plugin or turn it on for a project. Enabling it grants the listed access for everyone who can use that plugin in that project on this environment. Each view can use only its own declared tools. Turn the plugin off for the project in **Tools** to revoke access.

Existing installations and plugins enabled by an agent may show **Allow for this project** when you first open a view. Review the list again if the requested permissions or connection change. Changing a view’s styling alone keeps your approval.

A view can open another thread in this project or prepare an unsent draft if you granted those actions. Sending a message to an agent still requires confirmation. Fide also asks before running a tool automatically on tab open or restore.

Right-click a plugin view tab to **Reload**, toggle **Auto-reload on rebuild**, **Edit with agent**, or **Show plugin files**. Selecting **Edit with agent** keeps the view open beside your conversation, grants the current thread write access to the installed plugin folder, turns on auto-reload for that tab, and prefills the composer so you can describe the change you want. When the rebuilt HTML changes, tabs with auto-reload refresh automatically (keeping the previous working view if a build fails), while other open tabs show a **Reload** banner; if `plugin.json` changes capabilities, Fide returns to permission review. Local-folder installs edit that source folder in place, and all projects using the installation share the changes. Keep a backup before uninstalling or replacing the plugin. You don’t need a Git fork.

Turning a tool off for agents leaves authorized views working. Approving a view gives no new permissions to agents or hooks. If a plugin declares shared connection dependencies (`extensions["work.fide"].connections`), bind each dependency to an existing standalone or plugin-owned MCP connection under **Tools → Plugins → `<plugin>` → Shared connections**—even when that standalone server is turned off for agents. Each Fide-managed connection has a stable identity so two accounts at the same URL stay distinct. Switching accounts or replacing a source connection requires fresh view review; use **Check tools** (and **Fix with agent** if a tool schema drifts) or **Unbind** to disconnect a consumer without removing the shared server. If a connection needs sign-in or a tool is missing, check **Tools** and retry.

## Plugin hooks

Plugins can declare hooks under `extensions["work.fide"].hooks` that call one of the plugin's MCP tools when Fide events happen—for example posting a summary to Linear when a thread settles, or checking a prompt before it runs.

- **Supported events:** `thread.created`, `turn.completed`, `thread.settled`, `pull-request.changed`, and `prompt.submit`.
- **Approval required:** Hooks never run until you review and approve them during install or under the plugin's **Hooks** section in **Settings → Tools**. Review lists each trigger, destination MCP server and tool, and the exact event fields sent. If a plugin's hooks change later, Fide pauses them and marks them **Changed** until you approve again.
- **Background event hooks:** `thread.created`, `turn.completed`, `thread.settled`, and `pull-request.changed` hooks run once per event in the background for enabled projects. Failures are reported in the thread without blocking or retrying your work.
- **Prompt hooks (`prompt.submit`):** Run before a person's message is dispatched (never on scheduled tasks, compaction, or system continuations) and can either append extra context to the prompt or refuse it with a reason shown in the thread.

## Turn a plugin server off or on

Open **Tools → MCP servers** and find **MCP servers from plugins**. Choose the environment or project first. Its switch controls the tools and resources agents can access through that server, even while the server is disconnected. Projects inherit the environment setting unless they have an override. Switching back to the environment setting clears the project override.

Turning the server back on preserves tools you disabled individually. Other servers, plugin hooks, skills and separate connections stay as they were. To disable the whole plugin for a project, use **Plugins**.

## Standalone MCP servers and skills

Manage standalone MCP servers and discovered skills from the **MCP servers** and **Skills** tabs in **Settings → Tools**—or right beside a conversation by opening the **Tools** tab in the thread's right panel, which opens automatically scoped to that thread's project and environment. Standalone servers can be edited in **Form** or **JSON** mode (saved secrets stay redacted as `"<stored secret>"` placeholders so switching modes never clears them). You can create, edit, and delete personal or project skills, inspect skill files with rendered Markdown preview, inspect or try tools on standalone, plugin-provided, and provider-native MCP servers, and toggle, move, copy, or remove servers under **MCP servers found in your agents** (`~/.claude.json`, `.mcp.json`, `~/.codex/config.toml`, `opencode.json`, `.cursor/mcp.json`, Kiro, Pi, Antigravity, fx) without leaving **Tools**. When a provider config file is malformed, an MCP server fails, or you want an agent to edit a skill or plugin file, **Fix with agent** / **Edit with agent** opens a draft thread on that environment with a prefilled, secret-free prompt.

The **MCP servers** and **Skills** tabs also list **MCP servers from plugins** and **Skills from plugins** (opening a plugin skill shows its files directly with an **Open plugin** link in the header). On the **Skills** tab, your **Project skills**, **Personal skills**, and **Skills from plugins** appear first, followed by agent-owned built-in and agent-plugin skills grouped by agent. Built-in (`.system`) and plugin-managed skills are marked **Read-only** so edits aren't overwritten on update—create a personal or project skill with the same name to customize one. See [MCP servers and skills](./tools.md) for `settings.json` configuration details.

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

In **Settings → Tools** (on the **Plugins** tab), open the plugin and use the switch next to a project under **Overview → Projects** to turn it on or off for that project. Select **Remove** under **Overview → Source** to uninstall it from that environment and disable it for all projects there.

## Build your own plugin

See [Authoring plugins](./authoring-plugins.md) for the `plugin.json` and `mcp.json` package format, the `extensions["work.fide"]` schema (`inputs`, secrets, OAuth, and hooks), dual-manifest Claude Code support, and the [`plugin-author`](https://github.com/ChrisLally/fide-plugins/tree/main/plugin-author) validation skill.
