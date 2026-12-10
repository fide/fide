# Fide Connect Relay

> [!NOTE]
> Connect an environment to Fide Connect from the app under **Settings → Sharing & access** or with `fide connect`.

The relay is the hosted control plane for Fide Connect. It helps clients discover and connect to
remote environments, enforces Personal vs Shared workspace link access, provisions managed
Cloudflare tunnel endpoints, and delivers optional mobile notifications and Live Activities.

The relay is intentionally not in the hot path for normal Fide traffic. After a client connects,
regular API and WebSocket traffic goes directly between that client and the selected environment.
See [Connect & relay architecture](../../docs/internals/06_t3-connect.md) for the larger system
design.

## Responsibilities

The relay owns:

- Linking Fide environments to a Fide account or workspace (Personal and Shared access modes).
- Provisioning and tracking managed environment endpoints over Cloudflare tunnels.
- Verifying Fide JWTs against Fide's JWKS endpoint (`${FIDE_JWT_ISSUER}/fide/jwks`) and issuing
  short-lived credentials used to connect clients to linked environments.
- Listing linked environments and registered mobile devices for an account or workspace.
- Registering mobile notification preferences and APNs or FCM tokens.
- Receiving published agent activity and delivering notifications or Live Activity updates.
- Persisting relay state in Neon Postgres (via Cloudflare Hyperdrive) and exposing relay traces for
  diagnostics.

The environment server and relay have separate credentials and trust boundaries. Read
[Environment Authentication Profile](../../docs/internals/04_environment-auth.md) before changing
token, credential, or authorization behavior.

## Code Map

- [`alchemy.run.ts`](./alchemy.run.ts) defines the deployed Alchemy stack.
- [`src/worker.ts`](./src/worker.ts) wires Cloudflare bindings, runtime layers, queues, and HTTP APIs.
- [`src/http/Api.ts`](./src/http/Api.ts) contains the relay HTTP handlers and authentication
  boundaries.
- [`src/fide/`](./src/fide/AGENTS.md) holds Fide-owned relay logic: Fide JWT/JWKS verification
  (`fideAuth.ts`), workspace access checks (`fideAccess.ts`), Personal/Shared link access modes
  (`linkAccessMode.ts`), Fide server linking (`fideServerLink.ts`), and managed endpoint naming
  (`managedEndpointNames.ts`).
- [`src/environments`](./src/environments) contains environment linking, credentials, endpoint
  provisioning, and connection flows.
- [`src/agentActivity`](./src/agentActivity) contains mobile device registration, activity state,
  APNs and FCM delivery, and queue processing.
- [`src/auth`](./src/auth) contains relay token and DPoP proof handling.
- [`src/persistence/schema.ts`](./src/persistence/schema.ts) defines persisted relay state. Keep
  schema and migration changes together.

Shared request and response schemas live in
[`packages/contracts/src/relay.ts`](../../packages/contracts/src/relay.ts). Shared client-side relay
calls live in
[`packages/client-runtime/src/relay/managedRelay.ts`](../../packages/client-runtime/src/relay/managedRelay.ts).

## Working Locally

Install dependencies from the repository root, then run focused relay checks:

```sh
pnpm install
cd infra/relay
pnpm exec vp test run
pnpm exec vp run t3code-relay#typecheck
```

To run a single test file while iterating:

```sh
pnpm exec vp test run src/fide/fideAccess.test.ts
```

Before finishing a change, run `pnpm check:changed` from the repository root (avoid repo-wide
checks). Backend changes should include tests that exercise real business logic with external
dependencies mocked at the boundary.

## Deployment

The relay deploys with the Alchemy CLI (`vp run --filter t3code-relay deploy` runs `alchemy deploy`
in this directory):

```sh
vp run --filter t3code-relay deploy
```

The stack provisions the Cloudflare Worker and queues, managed tunnel endpoint resources, Neon
Postgres via Hyperdrive, and optional Axiom observability. Copy
[`infra/relay/.env.example`](./.env.example) to `infra/relay/.env` (or pass `--env-file`) and fill
in your deployment values before deploying. Required runtime configuration includes Cloudflare DNS
zones (`RELAY_API_ZONE_NAME`, `RELAY_TUNNEL_ZONE_NAME`), Neon credentials, and Fide JWT verification
(`FIDE_JWT_ISSUER`, `FIDE_JWT_AUDIENCE`). Set `APNS_ENABLED=false` for deployments without Apple
push credentials.

The `prod` Alchemy stage owns the retained Neon Postgres project (`fide-relay`) and Cloudflare DNS
zones. Non-production stages reference that project and provision an isolated Neon branch, so deploy
`prod` before creating developer stages:

```sh
vp run --filter t3code-relay deploy -- --stage prod
vp run --filter t3code-relay deploy -- --env-file .env.local
```

Alchemy defaults personal deployments to the `dev_$USER` stage. Relay custom domains apply DNS-safe
sanitization to the stage name, so `prod` uses `relay.<RELAY_API_ZONE_NAME>` and a personal stage
`dev_alice` uses `relay-dev-alice.<RELAY_API_ZONE_NAME>`. Managed environment endpoints are
provisioned under `RELAY_TUNNEL_ZONE_NAME` (`prod-<digest>.<RELAY_TUNNEL_ZONE_NAME>` in prod;
`<stage>-<digest>.<RELAY_TUNNEL_ZONE_NAME>` in personal stages). `RELAY_DOMAIN` remains available as
an explicit API domain override.

The stack's `PublishClientConfig` action ([`src/clientConfig.ts`](./src/clientConfig.ts)) writes the
deployed relay URL and tracing configuration into the repository-root `.env` when outputs change;
set `T3CODE_RELAY_CLIENT_CONFIG_ENV` to redirect it to another file.

See:

- [Relay Observability](../../docs/operations/05_relay-observability.md) for deployment tracing and diagnostics.
- [Connect & relay architecture](../../docs/internals/06_t3-connect.md) for environment linking and trust boundaries.
