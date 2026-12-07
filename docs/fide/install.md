# Install Fide

Fide runs coding agents on your own computer, on a remote server, or in a [cloud sandbox](./environments.md), and lets you drive them from [fide.work](https://fide.work) or the desktop app.

## Requirements

You need at least one installed, authenticated coding agent (provider) on the environment where your agents run. You can open Fide first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Command line

Install the `fide` command to `~/.local/bin`:

```bash
# macOS / Linux
curl -fsSL https://fide.work/install.sh | sh
```

To try once without installing, run `npx fide@latest` (requires Node.js).

| Task                          | Command                                                                   |
| ----------------------------- | ------------------------------------------------------------------------- |
| Start server and open web app | `fide` (or `fide ./my-project`)                                           |
| Start server without browser  | `fide serve`                                                              |
| Set up remote access          | `fide up` ([Remote access](./remote-access.md))                           |
| Run in the background         | `fide service install` ([Background service](./background-service.md))    |
| Update                        | `fide update`                                                             |
| Reclaim database space        | `fide doctor` ([Details](./background-service.md#reclaim-database-space)) |
| Uninstall                     | `fide uninstall`                                                          |

If `fide` reports a server is already running, connect with `fide pair` or pass a separate `--base-dir`. Run `fide --help` for all commands.

## Cloud sandboxes

If you don't want to keep a local machine awake, sign in at [fide.work](https://fide.work) and connect a Boat, Fly.io Sprites, or E2B hosting account under **Settings → Hosting**. Fide provisions the sandbox, starts its server, and connects it automatically—see [Cloud sandboxes](./environments.md).

## Mobile app

Fide works in mobile browsers at [fide.work](https://fide.work) and connects to your hosts via [Fide Connect](./remote-access.md) or a pairing link.

## Providers

Open **Settings → Providers**, select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**.

| Provider         | Install and authenticate                                                                                                 | Guide                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| **Codex**        | Connect with ChatGPT in Settings, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. | [Codex](./providers-codex.md)             |
| **Claude**       | Install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`.                               | [Claude](./providers-claude.md)           |
| **Grok Build**   | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                      | [Grok Build](./providers-grok.md)         |
| **Antigravity**  | Install managed runtime and sign in with Google in Settings.                                                             | [Antigravity](./providers-antigravity.md) |
| **OpenCode**     | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                   | [OpenCode](./providers-opencode.md)       |
| **Kiro**         | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                 | [Kiro](./providers-kiro.md)               |
| **Pi**           | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                | [Pi](./providers-pi.md)                   |
| **Muse Code**    | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                            | [Muse Code](./providers-muse.md)          |
| **fx**           | Install [fx](https://fx.sh) and run `fx login`.                                                                          | [fx](./providers-fx.md)                   |
| **ACP Registry** | Add GitHub Copilot and other agents in **Settings → Providers → Add provider → Show more**.                              | [ACP](./providers-acp.md)                 |

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during Fide's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
FIDE_CODEX_PROBE_TIMEOUT_MS=60000 FIDE_CLAUDE_PROBE_TIMEOUT_MS=60000 fide serve
```

| Provider     | Environment variable                 |
| ------------ | ------------------------------------ |
| Codex        | `FIDE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `FIDE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `FIDE_GROK_PROBE_TIMEOUT_MS`         |
| Antigravity  | `FIDE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `FIDE_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `FIDE_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `FIDE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `FIDE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `FIDE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `FIDE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

Existing `T3CODE_*` environment variable names still work for compatibility; when both are set, `FIDE_*` wins.

## Next steps

- [Workspaces](./workspaces.md): organize teams, environments, and hosting accounts.
- [Cloud sandboxes](./environments.md): launch BYOK sandboxes on Boat, Fly.io Sprites, or E2B.
- [Plugins](./plugins.md): add cross-provider skills and MCP servers.
- [Remote access](./remote-access.md): connect your own computers from anywhere.
- [Updating Fide](./updating.md): keep servers and providers up to date.
