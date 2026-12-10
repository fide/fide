# Fide docs

## Using Fide

Browse the published docs at **[fide.work/docs](https://fide.work/docs)**, or start with the source
index at **[docs/fide/README.md](./fide/README.md)**.

### Fide guides

- [Workspaces](./fide/workspaces.md) · [Cloud sandboxes](./fide/environments.md) · [Plugins](./fide/plugins.md) · [Tools & MCP](./fide/tools.md)
- [Install Fide](./fide/install.md) · [Remote access](./fide/remote-access.md) · [Fide Connect troubleshooting](./fide/fide-connect-troubleshooting.md) · [Updating Fide](./fide/updating.md)
- [Custom clients (SDK)](./fide/custom-clients.md) · [A2A server](./fide/a2a.md) · [Custom frontends](./fide/custom-frontends.md) · [FAQ](./fide/faq.md)

> [!NOTE]
> `docs/user/` holds upstream T3 Code user guides untouched for clean merges. `apps/docs` rewrites
> them to Fide terminology and overlays `docs/fide/` at build time. Edit Fide user guides in
> `docs/fide/`, not `docs/user/`.

---

## Working on Fide

Start with [AGENTS.md](../AGENTS.md), the [development runbook](./operations/00_development.md),
[contribution policy](../CONTRIBUTING.md), and [trademark policy](../TRADEMARK.md).

Internal docs preserve architectural decisions, trust boundaries, conventions, and cross-cutting
traps that the source alone does not explain. Most code changes do not need an internal
documentation update. Follow the [documentation rules](../AGENTS.md#documentation) before adding
anything.

### Internals (in reading order)

- [00 · Glossary](./internals/00_glossary.md)
- [01 · Architecture](./internals/01_architecture.md)
- [02 · Effect services](./internals/02_effect-services.md)
- [03 · Providers](./internals/03_providers.md)
- [04 · Environment auth](./internals/04_environment-auth.md)
- [05 · Remote environments](./internals/05_remote.md)
- [06 · Connect & relay](./internals/06_t3-connect.md)
- [07 · Server updates](./internals/07_server-updates.md)
- [08 · Product analytics](./internals/08_product-analytics.md)
- [09 · Connection runtime](./internals/09_connection-runtime.md)
- [10 · Web UI](./internals/10_web-ui.md)
- [11 · Mobile layout](./internals/11_mobile-layout.md)
- [12 · Mobile navigation](./internals/12_mobile-navigation.md)
- [13 · Mobile development lifecycle](./internals/13_mobile-development.md)
- [14 · Translating the UI (i18n)](./internals/14_i18n.md)
- [15 · Testing](./internals/15_testing.md)
- [16 · Performance regression checks](./internals/16_performance-regressions.md)
- [17 · Scripts](./internals/17_scripts.md)

### Runbooks

- [00 · Development and local builds](./operations/00_development.md)
- [01 · Dev container](./operations/01_devcontainer.md)
- [02 · Connect setup](./operations/02_connect-setup.md)
- [03 · Release](./operations/03_release.md)
- [04 · Observability](./operations/04_observability.md)
- [05 · Relay observability](./operations/05_relay-observability.md)
