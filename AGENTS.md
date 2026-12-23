# Fide custom frontend for T3 Code

This branch adds Fide workspaces to the custom frontend loaded by T3 Code Desktop. Keep it usable with the stock desktop and server. Keep the diff against T3 small enough to review at each upstream sync.

**Fide owns the workspace experience. T3 owns the coding experience.** Workspace context can reach into coding workflows. Fide can manage what context is shared, who can access it and what enters a thread through T3’s existing interfaces. Keep agent execution and session behavior with T3.

## Working in this branch

- Put Fide web features in `apps/web/src/fide/`. Keep changes elsewhere to the smallest integration points. Reuse T3 components and conventions. Preserve existing behavior when Fide is unavailable or signed out.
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
