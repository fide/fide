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

- **Plugins for tools and context:** Install portable skill and MCP bundles per environment with host-stored OAuth, secrets, and per-project tool control.
- **Desktop, web, and CLI (`fide`):** Orchestrate coding agents locally, over SSH, through Fide Connect, or in cloud sandboxes on your own accounts.
- **Client API:** Project-scoped HTTP/SSE backend for custom agent frontends.

This repository contains the MIT-licensed core workspace: client, server, plugin runtime, and relay integration. Self-host it free for personal or work use and inspect what runs on your machines. Fide's hosted workspace platform (`fide.work`) lives in a separate private repository.

## Contributing

This repository is open source under the MIT license for inspection, self-hosting, and auditing. While Fide is maintained by a single contributor, we are not accepting external pull requests yet. See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License and trademarks

- Fide is a proud independent fork of [T3 Code](https://github.com/pingdotgg/t3code). T3 Tools, Inc. does not maintain, endorse, or have an affiliation with Fide.
- Source code is licensed under the [MIT License](./LICENSE).
- Fide branding and trademarks are governed by [TRADEMARK.md](./TRADEMARK.md).
- See the [T3 Code trademark policy](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md) for upstream T3 marks and the [icon source notes](./assets/README.md) for how Fide uses its own artwork.
