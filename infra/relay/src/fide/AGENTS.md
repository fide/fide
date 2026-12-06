# Fide relay code

This directory holds relay code that exists only in Fide. Everything outside it is upstream T3 Code, kept close to upstream so merges stay small.

- Put Fide-only relay logic and its tests here (such as Fide JWT/JWKS verification in `fideAuth.ts`).
- Keep edits to upstream `infra/relay/src/` files (`http/Api.ts`, `Config.ts`, `worker.ts`) small call sites into this directory.
- Keep upstream `RelayConfiguration` and test-fixture shapes compatible where possible so Fide changes do not fan out across unrelated `infra/relay/src/**/*.test.ts` files.
- Do not delete or rename upstream relay files that Fide supersedes; stop calling them instead.
