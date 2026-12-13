<p align="center">
  <a href="https://fide.work">
    <img src="./apps/web/public/icon-192x192.png" width="80" height="80" alt="Fide logo" />
  </a>
</p>

<h1 align="center">Fide</h1>

<p align="center">One workspace for every agent on your team.</p>

<p align="center">
  <a href="https://fide.work"><strong>Website</strong></a> ·
  <a href="https://fide.work/docs">Docs</a>
</p>

Fide runs coding agents across your environments, including Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok, and ACP agents, behind one desktop, web, and CLI interface.

## What's in this repository

- **Plugins and granular tool control:** Install portable skill, MCP, and hook bundles from GitHub or marketplaces per environment with host-stored OAuth and secrets, and manage standalone, plugin, and agent-native MCP servers, individual tools, and skills per project or thread.
- **Desktop, web, and CLI (`fide`):** Orchestrate coding agents locally, over SSH, through Fide Connect, or in cloud sandboxes on your own accounts, with live scope editing for paired clients.
- **A2A v1.0 and Client SDK:** Drive projects from external orchestrators over A2A v1.0 JSON-RPC or embed streaming agent threads in your own web app with per-project limits and revocable API keys.

This repository contains the MIT-licensed Fide web app, desktop app, CLI/server, plugin runtime, and relay — the same code that runs on `fide.work`. You can self-host and use all of it for free without a Fide account, and inspect everything that runs on your machines. `fide.work` adds an optional hosted service for teams that want managed accounts, workspaces, and remote access handled for them.

## Contributing

This repository is open source under the MIT license for inspection, self-hosting, and auditing. While Fide is maintained by a single contributor, we are not accepting external pull requests yet. See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License, legal, and trademarks

- Fide is an unofficial, independent fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.
- Source code is licensed under the [MIT License](./LICENSE).
- Fide branding and trademarks are governed by [TRADEMARK.md](./TRADEMARK.md).
- Legal and security policies: [Terms of Service](./legal/terms.md) ([fide.work/terms](https://fide.work/terms)), [Privacy Policy](./legal/privacy.md) ([fide.work/privacy](https://fide.work/privacy)), and [Security Policy](./legal/security.md) ([fide.work/security](https://fide.work/security)).
- See the [T3 Code trademark policy](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md) for upstream T3 marks and the [icon source notes](./assets/README.md) for how Fide uses its own artwork.
