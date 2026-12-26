# Fide custom frontend for T3 Code

This branch adds Fide workspaces to the custom frontend loaded by T3 Code Desktop. Keep it usable with the stock desktop and server. Keep the diff against T3 small enough to review at each upstream sync.

**Fide owns the workspace experience. T3 owns the coding experience.** Workspace context can reach into coding workflows. Fide can manage what context is shared, who can access it and what enters a thread through T3’s existing interfaces. Keep agent execution and session behavior with T3.

**The frontend host owns integration. Extensions own their features.** Host desktop guards live in `apps/web/src/lib/` (`desktopCompatibility.ts`, `clerkNavigation.ts`) and stay active even when no extensions are registered. The compiled-in extension host lives in `apps/web/src/extensions/`.

## Working in this branch

- Put Fide web features in `apps/web/src/fide/`, packaged as `fideExtension` (`apps/web/src/fide/fideExtension.tsx`) and registered once in `apps/web/src/extensions/registry.ts`. Upstream T3 files must only import `~/extensions/*` (never `~/fide/*`). Extensions may import T3 UI and state modules (`~/components/ui/*`, `~/state/*`, `~/localApi`) directly at compile time.
- Use `FideProvider`, `useFide`, and `FideContext` for Fide's root app state (never `FideCloud*`). Keep client initialization lazy and guarded in `apps/web/src/fide/fideClients.ts` so module import and unregistered builds create no Fide clients or requests.
- Keep ownership explicit in `apps/web/src/extensions/`: additive contributions (`contribute`: sidebar footer, project settings rows, project context menu, Tools wrappers and tabs) compose in registration order with namespaced IDs and per-contribution error isolation; exclusive replacements (`replace`: settings account controls, account dialog, Tools MCP panel, device approval page) allow at most one owner and fall back to stock T3 on failure. App providers wrap children in a passthrough error boundary so an extension crash never unmounts the T3 router. Keep `/connect/device` as a file route (`apps/web/src/routes/connect_.device.tsx`) so disabling Fide never falls through to `/$environmentId/$threadId`.
- Reuse T3 components and conventions. Keep changes outside `src/extensions/` and `src/fide/` to minimal host call sites or reusable upstream generalizations. Preserve existing behavior when Fide is unavailable, unregistered or signed out.
- Keep Fide accounts, workspace selection and gateway data independent of T3 Connect. T3 environments own their local MCP servers. Preserve the distinction between workspace access and environment permissions.
- Keep upstream branding, docs, workflows and runtime behavior intact. Discuss changes requiring desktop, server or protocol support before extending the experiment there.
- Keep credentials out of logs and client storage. Use configured service origins. Consider remote access, workspace switches, sign-out and reconnects when handling cached data.

## UI copy

Write new Fide copy in plain English using JSX text, strings and template literals. Do not add GT translation wrappers or message keys for Fide. Keep upstream translations intact when reusing T3 controls and messages.

Leave all upstream locale catalogs untouched, including `apps/web/src/i18n/translations/*.json`. Never run translation generation for Fide changes. If a check reports drift, investigate the source and report unresolved upstream differences. Do not regenerate, translate or reformat catalogs to satisfy it.

## Verification and sync

- Use pnpm. Run targeted unit tests and type-aware checks for changed files. From the checkout root use `pnpm exec vp test run <test files>` and `pnpm exec effect-tsgo vp lint --type-aware --type-check <paths>`. Run one test command at a time. Avoid repo-wide checks and headless browser tests. Report what you verified.
- Keep unrelated work intact. Do not commit, push, restart services or modify live app data unless requested.
- For integrated development run `pnpm dev -e` from the sibling `fide-internal` checkout. For an explicitly requested upstream merge use `pnpm sync:upstream -e` there. It targets the `fide-experiment` branch and pushes on success.
- [T3's agent guide](T3-CODE-AGENTS.md) is a verbatim upstream reference, refreshed by sync. This file governs the experiment. Use the reference for relevant T3 engineering details only.
