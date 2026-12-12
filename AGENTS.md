# Fide

Fide is the shared workspace and control plane for coding agents. A Node WebSocket server wraps provider CLIs and agents (Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok, and ACP agents), adds portable skill/MCP/hook plugins, granular tool controls, A2A v1.0, and the Client SDK, and serves desktop, web, and CLI (`fide`) clients. See [README.md](README.md) for an overview.

## What matters in Fide

- **Open core:** This repository is open source under the MIT license for inspection, self-hosting, and auditing. Fide branding and trademarks are governed by [TRADEMARK.md](TRADEMARK.md).
- **Performance without compromise:** Treat performance as part of the product. Keep WebSocket payloads lean, avoid continuously repainting animations that peg the GPU on high-refresh displays, and keep long lists and background work cheap.
- **Remote ready:** Environments may be local, over SSH, over Tailscale, behind Fide Connect, or in cloud sandboxes, with multiple clients connected at once. Make new features work across connection modes and reconnects.
- **Multi-surface:** Fide ships as a desktop Electron app (bundling the server runner), a web app (hosted at `fide.work` and served locally by `fide`), and a CLI (`fide`), alongside mobile clients. Support the applicable surfaces consistently.

## Principles

Understand the real constraint, then choose the smallest model that makes correct behavior unsurprising. Do not preserve complexity merely because it exists or introduce machinery because it looks architecturally impressive. Fight scope creep and honor the maintainer's intent; these instructions are defaults that explicit maintainer preferences override.

- Add only what the task needs. Keep one authoritative source for configuration, behavior, and documentation; derive or reference it instead of duplicating it.
- Fail loudly with actionable errors rather than adding silent fallbacks or compatibility layers that hide broken state.
- Make behavior and status truthful. Show uncertainty and failures rather than guessing or displaying stale labels.

## Terminology

- **you** = the agent reading this file. **we / maintainers** = the people building Fide. **user** = the person directing coding agents in Fide. **agent** = a coding agent running inside Fide.
- **environment** = a runtime host and the machine, filesystem, provider credentials, and state it owns (use **sandbox** for cloud-provisioned ones; avoid **machine** as a separate UI category).
- **provider** = a coding-agent provider such as Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok, or ACP.
- Other domain terms (project, thread, turn, checkpoint, etc.): [00_glossary.md](docs/internals/00_glossary.md).

## The three ways to hurt yourself

1. **Killing by pattern.** Never use `pkill -f`, `pgrep | kill`, or `kill` on a PID found only by matching a name, path, or worktree string. Your own agent process may contain this path, and other dev servers may be running. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.fide/userdata` may be live application state in use while you work. Reading or copying from it is fine; never start a dev server against it, open it read-write, or clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks remote browsers.

## Hit every surface

The most common defect is a change that works on the path you tested and is missing elsewhere. Before calling work done, check which surfaces apply:

- **Entry points.** Chat view, Settings, command palette, CLI, and keybindings. Fixing one is not fixing the feature.
- **Clients.** Web, desktop (Electron shell/IPC), CLI, and mobile where applicable. Shared client logic lives in `packages/client-runtime`.
- **Providers.** Every provider adapter needs a decision, even if the decision is "not supported here".
- **Agents.** Capabilities a user triggers should live behind shared service methods reachable by MCP tools, A2A, and scheduled tasks, not inline handler code.
- **Contracts.** Wire changes go in `packages/contracts` so server, web, desktop, and mobile stay aligned.
- **Permissions.** The server must enforce permissions at execution time against the destination resource. UI gating alone is not authorization.
- **Reverse states.** Every way in needs a way out and a way to inspect current state (close/reopen, enable/disable, revoke).
- **Connection modes.** Local, SSH, Fide Connect relay, tunnel, and sandboxes; reconnects, multi-device, and multi-environment.
- **Docs.** Check whether the change makes existing guidance inaccurate. Follow [Documentation](#documentation).

## Dev servers and test data

See [00_development.md](docs/operations/00_development.md) for setup, ports, seeding (`vp run migrate-dev-db`), and [reusable dev auth](docs/operations/00_development.md#reusable-dev-credential). Agent-specific rules:

- **Worktree setup:** Wait while `.t3/setup-running` names a live PID; do not run `vp i` concurrently. If no setup marker exists, run `vp i` yourself.
- **Process lifecycle:** Start dev servers and builds from your own shell so they exit with your session—never detach with `systemd-run`, `nohup`, `setsid`, or `tmux` unless asked. Stop background tasks with your harness's own stop (`vp` does not forward SIGTERM to child Vite/server processes).
- **Sharing (`vp run dev --share`):** Wait for `pairingUrl:` and hand the full URL to the user. Never open the URL yourself or consume the user's one-time pairing link. Mint another with `node apps/server/src/bin.ts pair` if needed.
- **Test data:** Always copy in (never symlink) and refresh `statev2.sqlite`, not `state.sqlite`. Bring `secrets` / `settings.json` only if the flow under test needs them.
- **Extra checkouts:** Put `git worktree add` next to this worktree, not in `/tmp`, and remove it when done.

## Verifying

- Run `pnpm check:changed` for focused lint, type-check, Effect diagnostics, and unit tests on changed files. **Do not run repo-wide test runs** (`vp run -r test`) unless asked.
- Iterate with `pnpm exec effect-tsgo vp lint --type-aware --type-check <paths>` (type errors, lint, and Effect diagnostics for specific files or directories; plain `vp lint` leaves Effect diagnostics out), `pnpm exec vp run check` (whole-workspace check when needed), and `pnpm exec vp test run <files>` (run one Vitest command at a time; add `-t "<name>"` for large files). Run `node -e` snippets from the owning package (`effect` does not resolve from repo root).
- Do not write or run headless browser tests (`*.browser.test.*`, Vitest browser mode, Playwright, headless Chromium); they cost too much CPU. Cover logic with focused, deterministic unit tests (no fixed sleeps; see [15_testing.md](docs/internals/15_testing.md) for draining async work and the keep bar), and check interactive browser behavior in the running app.
- **Evals:** `evals/` checks how models behave with model-facing text (agent instructions, MCP tool descriptions and schemas, and generated titles). Read [evals/README.md](evals/README.md) before changing that text.

## Commits and pull requests

- Give every commit, not only pull requests, a conventional, plain-language title that says what changed for the product (`fix(relay): owners can clean up links after sharing changes`), not how the code was edited.
- Never open a PR unless explicitly asked, and see [CONTRIBUTING.md](CONTRIBUTING.md) for the current contribution policy.
- Check `git remote get-url origin` before forge commands. Keep one request to one PR; explain the problem, the fix, and verification evidence (attach before/after screenshots or a short recording for UI changes rather than committing media files).

## Documentation

Most code changes do not need an internal documentation change; agents can read the code.

- `docs/internals/` holds architectural decisions, cross-component constraints, and implementation traps that are hard to discover from source. Do not enumerate fields, narrate control flow, or maintain file catalogs; rewrite or remove stale text in place.
- `docs/fide/` holds Fide's public user guides (indexed in [docs/fide/README.md](docs/fide/README.md)), written in the shipped product's voice without implementation details. Verify edits with `pnpm --filter @t3tools/docs test` and `pnpm --filter @t3tools/docs check` (and `build` to refresh static output).
- `docs/operations/` holds maintainer setup, release, and debugging runbooks. Keep end-user guides in `docs/fide/`.
- Do not commit implementation plans, research notes, or agent scratch files to this repository.

## Where code lives

- `apps/server` — WebSocket server, event-sourced orchestration (`Orchestrator` → `EventSink` → `EffectWorker`), providers, checkpointing, plugins, A2A, and Client SDK. Fide-owned server code lives in [apps/server/src/fide/](apps/server/src/fide/AGENTS.md). Read [02_effect-services.md](docs/internals/02_effect-services.md) and `.repos/effect/LLMS.md`.
- `apps/web` — React/Vite UI; Fide-owned web code lives in [apps/web/src/fide/](apps/web/src/fide/AGENTS.md). `apps/desktop` wraps it in Electron; `apps/mobile` and `apps/mobile-nitro` are mobile clients; `apps/docs` builds public docs with Blume.
- `infra/relay` — Relay worker; Fide-owned relay code lives in [infra/relay/src/fide/](infra/relay/src/fide/AGENTS.md).
- `packages/contracts` — Effect/Schema wire contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` — Shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` — Client connection and domain state shared across clients.
- `packages/fide-auth`, `packages/fide-ui` — Shared Fide auth and UI packages.
- `.repos/` — Vendored read-only references. Never edit or import from them.

### Internal docs by area

Read the matching doc before changing code in that area:

| Area                                       | Read first                                                                                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & orchestration               | [00_glossary.md](docs/internals/00_glossary.md), [01_architecture.md](docs/internals/01_architecture.md)                                                                                          |
| Server Effect services & errors            | [02_effect-services.md](docs/internals/02_effect-services.md)                                                                                                                                     |
| Providers & ACP                            | [03_providers.md](docs/internals/03_providers.md)                                                                                                                                                 |
| Auth, MCP, guest links, assets, security   | [04_environment-auth.md](docs/internals/04_environment-auth.md), [SECURITY.md](SECURITY.md)                                                                                                       |
| Remote routes, peer links, previews        | [05_remote.md](docs/internals/05_remote.md)                                                                                                                                                       |
| Connect & relay                            | [06_t3-connect.md](docs/internals/06_t3-connect.md)                                                                                                                                               |
| Server updates & crash recovery            | [07_server-updates.md](docs/internals/07_server-updates.md)                                                                                                                                       |
| Telemetry & analytics                      | [08_product-analytics.md](docs/internals/08_product-analytics.md)                                                                                                                                 |
| Client connection & sync runtime           | [09_connection-runtime.md](docs/internals/09_connection-runtime.md)                                                                                                                               |
| Web UI primitives, styles & React Compiler | [10_web-ui.md](docs/internals/10_web-ui.md)                                                                                                                                                       |
| Mobile layout, navigation & dev lifecycle  | [11_mobile-layout.md](docs/internals/11_mobile-layout.md), [12_mobile-navigation.md](docs/internals/12_mobile-navigation.md), [13_mobile-development.md](docs/internals/13_mobile-development.md) |
| Translations & UI copy                     | [14_i18n.md](docs/internals/14_i18n.md)                                                                                                                                                           |
| Writing & reviewing tests                  | [15_testing.md](docs/internals/15_testing.md)                                                                                                                                                     |
| Wire budgets, server metrics & perf        | [16_performance-regressions.md](docs/internals/16_performance-regressions.md)                                                                                                                     |
| Repo & package scripts                     | [17_scripts.md](docs/internals/17_scripts.md)                                                                                                                                                     |

## Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative). Keep raw RPC clients inside `rpc/`.
- Server features are Effect services using `Effect.fn("Service.operation")` with thin transport handlers; see [02_effect-services.md](docs/internals/02_effect-services.md).
- `apps/web/src/components/ui` exports own their look (`shadcn/no-restyle` enforces this); see [10_web-ui.md](docs/internals/10_web-ui.md).
- Prefer inferred types over annotations; avoid `any`.
- Default to no comment. Write one only for a constraint, external quirk, or invariant the code can't show (1–4 lines max).
- React effects are only for synchronizing with external systems. Derive in render and act in handlers; any remaining effect states its reason with an inline disable comment.
- No continuously repainting animations; they peg the GPU on high-refresh displays.
- Read [SECURITY.md](SECURITY.md) before auditing or triaging security reports.
- If a rule here fights the task in front of you, say so loudly and get sign-off before breaking it.

## Upstream base

Fide is an independent fork of [T3 Code](https://github.com/pingdotgg/t3code) and regularly merges upstream updates. To keep merges clean:

- Put Fide-only code in `src/fide/` directories (`apps/web/src/fide/`, `apps/server/src/fide/`, `infra/relay/src/fide/`) and keep edits to shared upstream files small. Stop importing superseded upstream files instead of deleting them.
- Keep internal `t3` and `@t3tools/*` names intact while build-time transforms rebrand user- and agent-facing copy to Fide (`packages/shared/src/fide/agentTextBuild.ts`, `apps/server/src/fide/McpToolNames.ts`, `packages/shared/src/fide/uiTextBuild.ts`, `apps/docs/scripts/docsRewrite.mjs`). Leave upstream UI strings, agent strings, `docs/user/`, and locale JSON files untouched unless a semantic override is needed (`docs/fide/` for docs, `apps/web/src/fide/uiTextCoverage.test.ts` for UI exceptions).
- Upstream's original agent guide is kept verbatim at [T3-CODE-AGENTS.md](T3-CODE-AGENTS.md) for reference; never edit it directly (upstream syncs overwrite it).
