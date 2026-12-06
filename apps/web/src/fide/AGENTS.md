# Fide web code

This directory holds web code that exists only in Fide. Everything outside it is upstream T3 Code, kept close to upstream so merges stay small.

- Put new Fide-only web code here and prefix components with `Fide` (for example `FideSandboxRow`).
- Say `Sandbox` for what the user sees (`FideSandboxRow`), `Cloud` for the account and connection layer behind it (`FideCloudProvider`, `cloudConnections`), and keep the Fide backend's own names in `convexApi.ts`.
- Import siblings with `./` and everything outside this directory with `~/`.
- Keep edits to upstream files tiny calls into this directory, or isolate them behind an import swap or Vite alias. Do not rename, delete, or re-indent upstream files or add Fide-only variants to `src/components/ui/`.
- Put branding changes in `src/branding.ts`, `index.html`, and `public/` instead of editing individual upstream components.
- Write user-facing text here as plain English strings, not `useGT` or `<T>`, so Fide changes never touch upstream `src/i18n/translations/*.json`.
- Do not write or run `*.browser.test.tsx` tests (headless Chromium through Vitest's `browser` project); they cost too much CPU. Cover logic with unit tests (`vp test run --project unit <files>`), and check UI by clicking through the running app in the preview browser. Upstream's browser tests stay in the tree for clean syncs but are not run here.
