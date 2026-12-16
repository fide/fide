---
slug: index
---

# Fide User Guide

Welcome to Fide. Fide is the shared workspace and control plane for coding agents, with team workspaces, bring-your-own-cloud sandboxes, and cross-provider plugins. Fide is a proud fork of [T3 Code](https://github.com/pingdotgg/t3code).

## How Fide works

Fide gives the coding agents running on your computers, servers, or cloud sandboxes one fast, unified interface on the web ([fide.work](https://fide.work)) and desktop.

![Desktop, web, and phone clients connect to the Fide server on your host, which drives the coding agents installed there; agents talk directly to your provider](./images/how-it-works.svg)

### Core concepts

- **Workspaces**: Personal or team workspaces organize your environments, cloud sandboxes, hosting accounts, workspace apps, groups, and members ([Workspaces](./workspaces.md)).
- **Fide Connect**: The optional managed service on [fide.work](https://fide.work) that links remote environments without port-forwarding and hosts workspace **Apps**, **Accounts**, and portable MCP **Connections** ([Remote access](./remote-access.md), [Tools](./tools.md#workspace-apps-accounts-and-connections)). Local, SSH, and direct pairing work without an account.
- **Environments & cloud sandboxes**: Run a Fide server on your own machine (laptop, workstation, VPS) or spin up a BYOK cloud sandbox on Boat, Fly.io Sprites, or E2B ([Cloud sandboxes](./environments.md)).
- **Plugins**: Install [Agent Plugins](https://agent-plugins.org) (skills and MCP servers) once on an environment and choose which projects can use them across every provider ([Plugins](./plugins.md)).
- **Bring your own agents**: Fide drives the agent harnesses you already use—Claude Code, Codex, Grok Build, Google Antigravity, OpenCode, Kiro, Pi, Muse Code, fx, or any [ACP](./providers-acp.md) agent.
- **Projects, threads & worktrees**: Point a project at a folder or repo on an environment, start parallel threads in isolated Git worktrees, and switch providers mid-thread.

## Quickstart

1. **Open [fide.work](https://fide.work)** to start a personal workspace or join your team's workspace ([Workspaces](./workspaces.md)).
2. **Connect an environment**: Install the `fide` CLI on your computer ([Install Fide](./install.md)) or launch a [cloud sandbox](./environments.md).
3. **Authenticate at least one provider** in **Settings → Providers** (for example, `claude auth login` or `codex login`).
4. **Open or clone a project** and start a thread ([Working with threads](./thread-sidebar.md)).

---

## Documentation index

### Fide platform

- [Workspaces](./workspaces.md) — Creating, switching, and renaming workspaces, inviting teammates, managing roles and groups.
- [Cloud sandboxes](./environments.md) — Provisioning BYOK cloud sandboxes on Boat, Fly.io Sprites, and E2B, one-click connect, and pause/resume.
- [Plugins](./plugins.md) — Installing cross-provider skill, MCP, and hook plugins on an environment, copying bundles across environments, and managing Tools per project or from a thread's right panel.
- [Authoring plugins](./authoring-plugins.md) — Building Agent Plugins 1.0.0 packages with `extensions["work.fide"]` settings, secrets, OAuth, hooks, and dual-manifest Claude Code support.

### Getting started

- [Install Fide](./install.md) — `fide` CLI, hosted web app, cloud sandboxes, and provider setup.
- [Welcome page](./welcome-page.md) — First-run setup and importing existing Claude, Codex, and Pi sessions.
- [FAQ](./faq.md) — Common questions on pricing, subscriptions, privacy, workspaces, and troubleshooting.

### Everyday workflow

- [Working with threads](./thread-sidebar.md) — Starting threads, scratch threads, pinning, settling, snoozing, archiving, and side chats.
- [Messages and context](./composer.md) — Composer formatting, attachments, queueing/steering, `@` threads/models, `#` PRs, `/goal`, stash, and rewind.
- [Permission modes](./permission-modes.md) — Supervised, Auto-accept edits, Auto, Full access, push-hook prompts, and provider differences.
- [Diffs and workspace files](./diffs.md) — Turn diffs, branch comparisons, commits view, file editor, and inline review comments.
- [Source control](./source-control.md) — GitHub, GitLab, Forgejo/Gitea, Bitbucket, Azure DevOps, GitCafe, Cursor Origin, Linear and Jira issues, PR review guides, stacks, and PR watching.
- [Activity log](./activity-log.md) — Inspecting tool calls, hiding work logs / Zen mode, and screen reader announcements.
- [Subagents and delegation](./subagents.md) — Parallel Fide-delegated and provider-native subagents.
- [Context in portable handoffs](./portable-handoffs.md) — How conversation context transfers across provider switches and forks.
- [Files in question answers](./question-attachments.md) — Attaching files and images when answering agent questions.
- [Terminal](./terminal.md) — Integrated host terminals, scrollback limits, custom shells, and fish config.

### Workspace tools & media

- [Built-in browser](./browser.md) — Preview tabs, profiles, viewports, element picker, annotations, recordings, and agent browser access.
- [Import browser sessions](./browser-import.md) — Copying cookies from Chrome, Safari, Firefox, Zen, or Helium into the desktop preview browser.
- [Use Fide as your default browser](./default-browser.md) — Opening links and HTML files in Fide on macOS.
- [Devices](./devices.md) — Live iOS Simulators, Android Emulators, physical Android devices, SSH device hosts, and Simlock pools.
- [Visual replies and MCP apps](./html-renders.md) — Inline HTML charts/diagrams/mockups and interactive MCP Apps.
- [SnapShots](./snap-shot.md) — Desktop window capture with accessibility text attached to drafts.
- [Voice input](./voice-input.md) — On-device, environment, and cloud speech-to-text dictation and transcript cleanup.
- [Prompt links](./prompt-links.md) — Shareable prefilled draft links and thread links.

### Projects, automation & customization

- [Settings and project overrides](./project-settings.md) — Scope inheritance, pinning/archiving projects, worktree cleanup, scheduled tasks, and webhooks.
- [Project configuration and actions](./project-configuration.md) — Checked-in repo config, setup/dev/settle scripts, and schema reference.
- [Projects with several repositories](./multi-repo-projects.md) — Multi-repo folders, external folders, submodules, and custom worktree layouts.
- [Workflows](./workflows.md) — Durable multi-stage TypeScript workflows (Labs) with schedules, webhooks, and approvals.
- [Text generation models](./text-generation.md) — Fast/cheap API models for titles, commits, PR descriptions, and voice cleanup.
- [MCP servers, apps, and skills](./tools.md) — Managing standalone and provider-native MCP servers, workspace Apps, Accounts, and portable Connections under Fide Connect, skills, built-in Fide tool toggles, cross-project boundaries, and `settings.json` overrides.
- [Appearance and themes](./appearance.md) — Built-in themes, custom palettes/CSS, background images, LaTeX math, and environment themes.
- [Custom frontends on desktop](./custom-frontends.md) — Trying a live dev server or local build folder inside the Fide desktop window.
- [Keybindings](./keybindings.md) — Shortcuts, `keybindings.json` syntax, `when` conditions, and hardware keyboards.
- [Keyboard focus](./keyboard-focus.md) — Full keyboard workspace navigation (`F6`, sidebar, and settings).

### Providers

- [Codex](./providers-codex.md) — ChatGPT sign-in, CLI/shadow-home multi-account, image generation, async questions, Daybreak.
- [Claude](./providers-claude.md) — Multi-account `CLAUDE_CONFIG_DIR`, idle compaction, skills, MCP OAuth, Claude in Chrome, OpenRouter.
- [Grok Build](./providers-grok.md) — SDK sign-in, existing threads, MCP/plugins, and permissions.
- [Antigravity](./providers-antigravity.md) — Managed runtime, Google/Vertex sign-in methods, skills, and quotas.
- [OpenCode](./providers-opencode.md) — OpenCode 1.x/2.x, local vs. external servers, compaction, and approvals.
- [Kiro](./providers-kiro.md) — Kiro CLI V3, custom agents, and permissions.
- [Pi](./providers-pi.md) — Pi setup, extensions, thinking/speed tiers, and folder trust.
- [Muse Code](./providers-muse.md) — Muse CLI, `META_API_KEY`, and limitations.
- [fx](./providers-fx.md) — fx backends, effort, skills, and permissions.
- [ACP providers](./providers-acp.md) — ACP Registry agents and local ACP commands.

### Remote, mobile & integrations

- [Remote access](./remote-access.md) — Fide Connect, LAN/Tailscale pairing, desktop SSH, multi-route failover, load balancing, and linked environments.
- [Fide Connect troubleshooting](./fide-connect-troubleshooting.md) — Diagnosing tunnel, port 7844, DNS, clock, and account errors.
- [Mobile notifications](./mobile-notifications.md) — Push alerts, iOS Live Activities/widgets, and Android Live Updates.
- [Home Screen widgets](./home-screen-widgets.md) — Agent-built interactive widgets with buttons, checklists, and counters for your phone Home Screen.
- [Guest links](./guest-links.md) — Sharing a live thread with a teammate in their browser (no account needed).
- [Outside agents](./outside-agents.md) — Connecting Claude Code, Codex, ChatGPT, or bots to Fide over MCP, plus `fide thread` host scripting.
- [Custom clients](./custom-clients.md) — Connecting web apps to a Fide project with the Client API and streaming replies with the SDK.
- [A2A server](./a2a.md) — Exposing a project as an A2A v1.0 JSON-RPC endpoint with Agent Card discovery and SSE streaming.
- [Secrets](./secrets.md) — 1Password CLI references and private in-thread agent secret cards.
- [1Password service account](./secrets-1password-service-account.md) — Headless 1Password setup with a service account token.
- [1Password Connect](./secrets-1password-connect.md) — Headless 1Password setup with a Connect server.

### Operations, monitoring & admin

- [Running Fide in the background](./background-service.md) — Background user service, `service.env`, Linux OOM protection, and `fide doctor`.
- [Updating Fide](./updating.md) — Updating desktop, servers, providers, Stable/Nightly tracks, and restart continuation.
- [Usage and limits](./usage.md) — Token/cost tracking, custom model pricing, pooled subscription quotas, CLIProxyAPI hubs, and HTTP quota sources.
- [Maintenance, power, and diagnostics](./diagnostics.md) — Background activity profiles, keep awake, Diagnostics UI, and `fide trace`.
- [CLI reference (`fide`)](./cli.md) — Complete overview of `fide` subcommands.
- [Product usage data and diagnostics](./telemetry.md) — Telemetry opt-outs, agent feedback, mobile diagnostics, and OTLP export.
- [Triage an issue](./triage.md) — Letting an agent investigate a Fide bug and draft an issue.
- [Managed policy](./managed-policy.md) — Machine-wide enterprise configuration via JSON, macOS profiles, and Windows GPO/registry.
- [Open source licenses](./open-source-licenses.md) — Viewing third-party license notices in the app.
