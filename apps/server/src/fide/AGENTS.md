# Fide server code

This directory holds server code that exists only in Fide. Everything outside it is upstream T3 Code, kept close to upstream so merges stay small.

- Put Fide-only server routes, control endpoints, CLI subcommands, contracts, and tests here.
- Wire this directory into upstream `apps/server/src/` through minimal mount points (for example `server.ts` and `binMain.ts`), without modifying upstream server internals or unrelated server test files.
- Expose Fide branding wherever users or agents see a name, such as the `fide` MCP server and `fide_*` tools; keep upstream's internal `t3` identifiers, CLI flags, and wire protocol behavior so stock T3 clients and servers stay interoperable.
- Agent-facing text in upstream modules is rewritten at build time from `AGENT_TEXT_MODULES` (`packages/shared/src/fide/agentTextBuild.ts`); don't wrap those strings by hand. `agentTextLeak.test.ts` and `agentTextCoverage.test.ts` here guard it.
- Do not delete or rename upstream server files that Fide supersedes; stop routing to or calling them instead.
