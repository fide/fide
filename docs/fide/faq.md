# FAQ

## Is Fide a harness?

No. A harness turns an LLM into an agent (tools, execution loop, and results)—like Claude Code's Agent SDK or Codex App Server. Fide drives those harnesses through one shared workspace and control plane; it requires at least one installed agent on the target environment.

Bring your own: Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, or any [ACP agent](./providers-acp.md). See [Provider setup](./install.md#providers).

## How does Fide relate to T3 Code?

Fide is a proud fork of [T3 Code](https://github.com/pingdotgg/t3code) and stays compatible with stock T3 Code servers. Fide adds shared [workspaces](./workspaces.md), BYOK [cloud sandboxes](./environments.md) (Boat, Fly.io Sprites, and E2B), cross-provider [plugins](./plugins.md), granular [tool controls](./tools.md), and [A2A](./a2a.md) / [Client SDK](./custom-clients.md) APIs. To bring over existing projects and threads, see [Move from T3 Code](./environments.md#move-from-t3-code).

## Can I use Fide with my Claude Code or Codex subscription?

Yes, on **Personal** environments and your own machines. Fide uses the provider CLIs and sign-ins installed on your environment, staying within the terms of service of Claude Code, Codex, Google Antigravity, Grok Build, and official ACP bindings. On **Shared** environments and for **Environment API keys** (Client SDK or A2A), use a usage-billed provider such as an API key, Amazon Bedrock, or Google Vertex AI—see [Provider access on shared environments](./environments.md#provider-access-on-shared-environments).

## How much does Fide cost?

You bring your own model/agent subscriptions and your own compute (your computers or your own Boat, Fly.io Sprites, or E2B hosting accounts). See [Pricing](https://fide.work/pricing) for current workspace plans.

## How do I use Fide remotely?

Run `fide up` on any computer or server to connect via [Fide Connect](./remote-access.md), pair over LAN/Tailscale, or launch a [cloud sandbox](./environments.md) from [fide.work](https://fide.work).

## Why does Fide Connect keep disconnecting?

Open **Settings → Environments**, select the machine, and choose **Details**—the first failed check identifies the cause. See [Fide Connect troubleshooting](./fide-connect-troubleshooting.md). Tailscale also works as a direct fallback.

## Can I add multiple accounts for one provider?

Fide does not include an automatic multi-account switcher to avoid risking provider TOS bans. Adding a separate work/personal account is supported ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). For larger pools managed externally (e.g. via [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)), Fide can display pooled limits under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in **Settings → Providers** with its own environment variables and endpoint (your subscription setup stays untouched). See [OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers) and [Providers](./install.md#providers).

## Does my code go to Fide servers?

No. Code and prompts go directly from your environment (your computer or your BYOK cloud sandbox) to your chosen provider. With Fide Connect, traffic travels over a Cloudflare tunnel (`cloudflared` on your host); the relay coordinates the link without proxying your HTTP/WebSocket sessions.

## Worktrees are eating my disk. How do I clean them up?

Enable automatic cleanup or run **Delete now** in **Settings → Worktrees → Cleanup**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Is there voice input?

Yes—on-device speech on supported browsers/devices or via a paired environment. See [Voice input](./voice-input.md).

## Why is my provider not showing up?

Usually the provider CLI is not installed, not signed in, or not on the `PATH` of the **server machine** (especially with version managers). Authenticate on the server machine first (e.g. `codex login` or `claude auth login`) and set **Binary path** in **Settings → Providers** if needed.
