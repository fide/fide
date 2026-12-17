# MCP servers and skills

Fide can add MCP servers to agent sessions on an environment, manage skills across your agents, and run cross-provider [plugins](./plugins.md). Add, edit, and remove servers in **Settings → Tools** (or open **Tools** in a thread's right panel), or ask an agent to add one—it asks you for any secret in a private card. Either way, a value marked **Secret** goes to Fide's secret store, never into `settings.json`. You can also edit the environment's `<fide-home>/userdata/settings.json` (`~/.fide/userdata/settings.json` by default) directly; Fide reads the file as soon as it's saved, and agent sessions pick up changes when they next start.

## Find and restore an MCP server

Open **Settings → Tools → MCP servers** or the **Tools** panel in a thread. A startup warning opens **Needs attention** for the affected environment. If a sign-in is available, sign in there or open the original thread. A project shows its own failures and failures that affect the whole environment.

Under **MCP servers found in your agents**, the session switch controls a server name across supported Claude and Codex sessions on that environment, even from a project panel. It leaves the provider file alone. If you turned a server off in chat, find it under **Turned off in Fide sessions** and turn it back on there. A server supplied by Fide settings has its own switch. Codex cannot exclude names containing dots.

Open an agent server to inspect it or change its provider file. Choose the file carefully. Changes can affect tools outside Fide, and a project file may be checked into Git. Copying keeps the original entry. Moving removes it after Fide saves the new one. On environments running stock T3 Code, use **Found in your agents** to restore a server or import it without editing the provider file.

A **Possible match** can mean two accounts use the same address. Check the plugin and agent configurations before turning either off. **Added** indicates a matching configuration in the selected scope. It does not verify the account or workspace.

If `settings.json` isn't valid JSON or holds a value Fide can't read, Fide runs on default settings until the file is fixed. The server log says what it couldn't read.

## MCP servers

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only lowercase letters, digits, `-`, and `_`, up to 48 characters. Otherwise the JSON from a server's docs works as written. Never put a key or token in this file. Name an environment variable instead, as `${NAME}`, `${NAME:-default}`, or `${env:NAME}`:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

Fide fills in variables when an agent session starts, from the environment Fide runs in. On macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works for the desktop app too. A server that names a variable that isn't set is left out of the session, and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that line as it is to keep the key. Keys are stored under the server's name, so after renaming a server, set its keys again. Fide reads a value you write as written: a key typed into the file reaches the server as written. Header values and OAuth client secrets show hidden in the app, and the next settings save moves them to the secret store. On a **Shared** environment, use team credentials rather than personal accounts—anyone with unrestricted shell access can read files available to the environment's OS user. Keep private accounts on a separate **Personal** environment.

Most servers that sign in with OAuth need nothing more: the agent's thread shows a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with them yourself. In **Settings → Tools**, edit the server and fill in **OAuth client**, or give that client's ID and secret under `oauth` in the file, with the secret as a `${NAME}` variable or saved through the app:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

**Settings → Labs → MCP gateway** (`mcpGatewayEnabled`) is on by default on each environment. This local environment setting lets Fide sign in to environment and project OAuth MCP servers itself so every agent on that host reaches them through Fide without repeating OAuth in each agent's config. It is separate from the workspace **Apps**, **Accounts**, and **Connections** tabs below, which are managed by **Fide Connect** on `fide.work`. When an agent adds a server that needs sign-in, at environment or project scope, its thread shows a sign-in notice right away. Changing a server's address or removing it signs out of the old address.

**Settings → Tools** shows sign-in controls only for environment servers. Sign in to a project server from the notice in a thread. If you turn the MCP gateway off in Labs, only Claude and Codex use `oauth`; other agents connect without it.

Set `"enabled": false` on a server to switch it off without removing it. The names `t3-code` and `t3-code-direct` are reserved for Fide's own servers.

These servers come on top of any **MCP servers from plugins** (managed in [Plugins](./plugins.md)) and each agent's own config. Claude, Codex, Grok Build, OpenCode, and ACP agents (such as Kiro and Antigravity) get them. An ACP agent that doesn't support URL servers gets only command servers, plus servers Fide signed in to through the MCP gateway. OpenCode 1.x gets them only when Fide starts the OpenCode server, not one set by URL. Muse Code and Pi aren't supported yet.

## Workspace apps, accounts, and connections

When signed in to a Fide workspace on desktop or at `fide.work` through **Fide Connect**, **Settings → Tools** adds three workspace-wide tabs—**Apps**, **Connections**, and **Accounts**—so you can set up integrations once and attach scoped access to any environment (including cloud sandboxes) or external MCP client without leaving Fide. On desktop, a provider may open in your browser to ask for permission. Allow it to reopen Fide to finish connecting the account in the workspace where you started. If you self-host without Fide Connect, local environment MCP servers and plugins work without an account, and you can run the open-source MCP gateway ([github.com/fide/gateway](https://github.com/fide/gateway)) standalone and attach it as a remote MCP server.

- **Accounts:** Connect API-key or OAuth accounts for installed apps. Accounts can be personal (owned by you) or linked to an app for shared workspace use. On the web, OAuth sign-in opens in a popup window and refreshes your accounts automatically when it closes.
- **Apps:** Install apps from the catalog or import a remote MCP server by URL, bind or switch an app's shared account, activate or uninstall apps, and choose who can use each app (**Only you**—shown as the creator's name or **Only creator** on apps someone else added—**Everyone**, or **Selected groups**). Only people who can manage an app change its access, and selecting groups needs at least one group. Workspace owners and admins create and manage groups in **Settings → Members → Groups** (see [Workspaces](./workspaces.md#groups)); other members can share only with groups they belong to, so ask an owner or admin to create a group or add you to one. If an app is also shared with groups you aren't in, only an owner or admin can change its groups.
- **Connections:** Shows your **Full access** default card alongside any scoped connections you create.
  - **Full access** connects every app you currently have access to in the workspace and automatically grows as your app access changes. Use it for personal environments or personal external clients where you want all of your workspace tools in one endpoint; because its scope is tied to your personal access, it cannot be attached to a **Shared** environment.
  - **Scoped connections** let you pick a fixed subset of apps, choose which account each app runs as (an app-linked shared account or your personal account), filter which tools are exposed (**All tools**, **Read-only**, or specific selected tools), and set the connection's tool mode (such as exposing individual app tools directly for plugin views). Click a scoped card to edit it, or use its **Connect** menu to copy its MCP URL or attach it to an environment.
- **Attach to an environment:** From a card's **Connect** menu or via **Workspace connection** in **Settings → Tools → MCP servers**, pick an environment (including cloud sandboxes) and sign in once via OAuth. Because teammates with access to a **Shared** environment can use its authenticated MCP servers and tools, Shared environments only allow eligible scoped connections whose apps are shared with **Everyone** and use app-linked shared or credential-free accounts—never **Full access**, **Only you**, **Selected groups**, or personal accounts.
- **Connected clients and revocation:** Below your connection cards, **Connected clients** lists each individual client authorization with its access summary and last-used time. Use **Revoke client** on a single row to cut off just that client while leaving the connection and any other connected clients intact. To cut off every client using a scoped connection at once, open the connection card and revoke the connection from its editor.

## Skills

On the **Skills** tab in **Settings → Tools**, Fide shows your **Project skills**, **Personal skills**, and **Skills from plugins** first, followed by built-in and agent-plugin skills grouped by agent.

- **Editing skills:** You can create, edit, and delete personal or project skills directly in Fide. Built-in agent skills (such as `.system` folders) and plugin-managed skills are marked **Read-only** so edits aren't overwritten when the agent or plugin updates—create a personal or project skill with the same name to customize one.
- **Hiding skills in `settings.json`:** `"disabledSkills": ["grill-me"]` hides those skills from agents on the environment (use each skill's exact name). Only Claude, Codex, and OpenCode honor `disabledSkills`; agents that don't support hiding individual skills are labeled as managed in that agent.

## Built-in Fide MCP server and project boundaries

On a Fide server, **Fide** appears as a built-in server inside **Settings → Tools → MCP servers** (and in a thread's right-panel **Tools** tab). You can switch the entire built-in server on or off at the environment level or per project, or open it to configure individual tool groups and tools:

- **Groups and individual tools:** Toggle **Core**, **Threads & delegation**, **Source control & issues**, **Browser preview**, **Devices**, **HTML visuals**, **Schedules & workflows**, **Plugin management**, and **Environment administration** (which is locked off when cross-project access is disabled). Expand any group—or use the filter box—to inspect tool descriptions and schemas and toggle individual `fide_*` tools on or off.
- **Cross-project access:** On by default at the environment level and configurable per project inside the **Fide** server view. Turn off **Cross-project access** to prevent agents in that project from reading, listing, searching, or messaging threads in other projects, launching scratch threads, forwarding calls to linked environments, or running environment-administration tools. This boundary is one-way (it stops this project's agents from reaching out; it does not hide the project from other projects' agents).
- **When changes take effect:** Calls to disabled tools are refused immediately; some agents may still show a tool in their cached list until their session restarts.
- **Shell caveat:** Built-in tool scoping is a tool and orchestration boundary, not an OS sandbox. An agent running with shell/file access (`Auto` or `Full access`) still shares the environment's OS user; use a separate sandbox environment when you need OS-level isolation.

## Per project

Ask an agent to add a server for one project only, or switch servers and skills for a project in **Settings → Tools** (using the top scope selector) or from the thread's right-panel **Tools** tab. In `settings.json`, `projectSettingsOverrides`, keyed by project id, changes these for one project:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same name. One with only `"enabled"` switches an environment server off or on for the project. Under `disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment hides.
