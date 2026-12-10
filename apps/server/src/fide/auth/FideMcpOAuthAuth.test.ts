import { assert, it } from "@effect/vitest";
import { AuthSessionId, EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

import type { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import type { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide ClientAccessStore, not a forge UI client entry.
import type { ClientAccessStore } from "../client/ClientAccessStore.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide McpKeyAuth, not a forge UI client entry.
import { mcpTurnGateFor } from "../client/McpKeyAuth.ts";
import { UNRESTRICTED_TURN_GATE, type FideTurnGateShape } from "../turnGate.ts";
import {
  authenticateFideMcpRequest,
  type FideMcpAuthStores,
  fideMcpAuthStores,
} from "./FideMcpOAuthAuth.ts";
import {
  OAuthAudienceStoreError,
  type OAuthAudienceStore,
  type OAuthGrantRecord,
} from "./OAuthAudienceStore.ts";

const envId = EnvironmentId.make("env-1");
const projA = ProjectId.make("proj-a");
const projB = ProjectId.make("proj-b");
const sessionId = AuthSessionId.make("sess-1");

const makeRequest = (headers: Record<string, string>) =>
  HttpServerRequest.fromWeb(new Request("https://env.example.test/mcp", { headers }));

const stubEnvAuth = (overrides?: Partial<EnvironmentAuth["Service"]>): EnvironmentAuth["Service"] =>
  ({
    authenticateMcpClient: () =>
      Effect.succeed({
        sessionId,
        label: "Claude",
        access: "auto" as const,
        peerLink: false,
      }),
    ...overrides,
  }) as unknown as EnvironmentAuth["Service"];

const stubProjectStore = (activeIds: ReadonlyArray<ProjectId>): ProjectStoreV2["Service"] =>
  ({
    listShells: () => Effect.succeed(activeIds.map((id) => ({ id, title: id }))),
  }) as unknown as ProjectStoreV2["Service"];

/** Neither OAuth tests' bearer token nor a missing key reaches the key store. */
const noKeys = {
  verifyKey: () => Effect.succeed({ ok: false, reason: "invalid" }),
} as unknown as ClientAccessStore["Service"];

const botKey = {
  id: "key-1",
  name: "Bot",
  prefix: "fide_proj_abc",
  enabled: true,
  createdAt: "2026-12-07T00:00:00.000Z",
  scope: { kind: "projects" as const, projectIds: [projA, projB] },
  threadVisibility: "own-threads" as const,
  accessLevel: "auto" as const,
  protocols: ["mcp" as const],
  turnLimitSeconds: 600,
  allowedOrigins: [],
};

const stores = (input: {
  readonly audienceStore: OAuthAudienceStore["Service"];
  readonly projectStore: ProjectStoreV2["Service"];
  readonly clientAccessStore?: ClientAccessStore["Service"];
}): FideMcpAuthStores => ({ clientAccessStore: noKeys, ...input });

const legacyAudience = () => stubAudienceStore(() => Effect.succeedNone);

const stubAudienceStore = (
  getImpl: (id: string) => Effect.Effect<Option.Option<OAuthGrantRecord>, OAuthAudienceStoreError>,
): OAuthAudienceStore["Service"] =>
  ({
    get: getImpl,
  }) as unknown as OAuthAudienceStore["Service"];

it.effect(
  "fails closed when OAuthAudienceStore read/decode fails (never widens to all projects)",
  () =>
    Effect.gen(function* () {
      const scope = yield* authenticateFideMcpRequest({
        request: makeRequest({ authorization: "Bearer token" }),
        environmentId: envId,
        environmentAuth: stubEnvAuth(),
        fide: stores({
          audienceStore: stubAudienceStore(() =>
            Effect.fail(new OAuthAudienceStoreError({ problem: "corrupt json" })),
          ),
          projectStore: stubProjectStore([projA, projB]),
        }),
        hostedAppUrl: undefined,
      });
      assert.isUndefined(scope);
    }),
);

it.effect("rejects an A2A-bound OAuth token on /mcp", () =>
  Effect.gen(function* () {
    const scope = yield* authenticateFideMcpRequest({
      request: makeRequest({ authorization: "Bearer token" }),
      environmentId: envId,
      environmentAuth: stubEnvAuth(),
      fide: stores({
        audienceStore: stubAudienceStore(() =>
          Effect.succeedSome({
            sessionId,
            audience: { kind: "a2a", projectId: projA },
            projectIds: [projA],
          }),
        ),
        projectStore: stubProjectStore([projA, projB]),
      }),
      hostedAppUrl: undefined,
    });
    assert.isUndefined(scope);
  }),
);

it.effect(
  "intersects scoped /mcp OAuth grants with active projects and allows legacy /mcp tokens",
  () =>
    Effect.gen(function* () {
      const scoped = yield* authenticateFideMcpRequest({
        request: makeRequest({ authorization: "Bearer token" }),
        environmentId: envId,
        environmentAuth: stubEnvAuth(),
        // projB was deleted: only projA survives in projectScope
        fide: stores({
          audienceStore: stubAudienceStore(() =>
            Effect.succeedSome({
              sessionId,
              audience: { kind: "mcp" },
              projectIds: [projA, projB],
            }),
          ),
          projectStore: stubProjectStore([projA]),
        }),
        hostedAppUrl: undefined,
      });
      assert.isDefined(scoped);
      assert.deepEqual([...(scoped?.projectScope ?? [])], [projA]);

      const legacy = yield* authenticateFideMcpRequest({
        request: makeRequest({ authorization: "Bearer token" }),
        environmentId: envId,
        environmentAuth: stubEnvAuth(),
        fide: stores({
          audienceStore: stubAudienceStore(() => Effect.succeedNone),
          projectStore: stubProjectStore([projA]),
        }),
        hostedAppUrl: undefined,
      });
      assert.isDefined(legacy);
      assert.isUndefined(legacy?.projectScope);
    }),
);

it.effect(
  "authenticates Environment API keys on /mcp with own-threads visibility and active project pruning",
  () =>
    Effect.gen(function* () {
      const store = {
        verifyKey: ({ protocol }: { readonly protocol: string }) =>
          Effect.succeed({
            ok: true,
            key: { ...botKey, protocols: [protocol] },
          }),
      } as unknown as ClientAccessStore["Service"];

      const validKeySecret = `fide_proj_${"0123456789abcdef"}_${"A".repeat(43)}`;
      const scope = yield* authenticateFideMcpRequest({
        request: makeRequest({ "x-api-key": validKeySecret }),
        environmentId: envId,
        environmentAuth: stubEnvAuth(),
        fide: stores({
          audienceStore: legacyAudience(),
          projectStore: stubProjectStore([projA]),
          clientAccessStore: store,
        }),
        hostedAppUrl: undefined,
      });
      assert.isDefined(scope);
      assert.strictEqual(scope?.keyId, "key-1");
      assert.isTrue(scope?.ownThreadsOnly);
      assert.deepEqual([...(scope?.projectScope ?? [])], [projA]);

      // If all granted projects are deleted, key fails closed.
      const emptyScope = yield* authenticateFideMcpRequest({
        request: makeRequest({ "x-api-key": validKeySecret }),
        environmentId: envId,
        environmentAuth: stubEnvAuth(),
        fide: stores({
          audienceStore: legacyAudience(),
          projectStore: stubProjectStore([]),
          clientAccessStore: store,
        }),
        hostedAppUrl: undefined,
      });
      assert.isUndefined(emptyScope);
    }),
);

it.effect(
  "runs Environment API key turns through the commercial-only gate and OAuth sessions through the OAuth gate",
  () =>
    Effect.gen(function* () {
      const commercial: FideTurnGateShape = { ...UNRESTRICTED_TURN_GATE };
      const remote: FideTurnGateShape = { ...UNRESTRICTED_TURN_GATE };
      const gateFor = mcpTurnGateFor({ commercial, remote });
      const keyStore = {
        verifyKey: () => Effect.succeed({ ok: true, key: botKey }),
      } as unknown as ClientAccessStore["Service"];
      const authenticate = (headers: Record<string, string>) =>
        authenticateFideMcpRequest({
          request: makeRequest(headers),
          environmentId: envId,
          environmentAuth: stubEnvAuth(),
          fide: stores({
            audienceStore: legacyAudience(),
            projectStore: stubProjectStore([projA, projB]),
            clientAccessStore: keyStore,
          }),
          hostedAppUrl: undefined,
        });

      const keyScope = yield* authenticate({
        "x-api-key": `fide_proj_${"0123456789abcdef"}_${"A".repeat(43)}`,
      });
      assert.isDefined(keyScope);
      assert.strictEqual(gateFor(keyScope!), commercial);

      const oauthScope = yield* authenticate({ authorization: "Bearer oauth-token" });
      assert.isDefined(oauthScope);
      assert.isUndefined(oauthScope?.keyId);
      assert.strictEqual(gateFor(oauthScope!), remote);
    }),
);

it.effect("asks for the mcp protocol and refuses a key the store denies", () =>
  Effect.gen(function* () {
    const asked: string[] = [];
    const denying = (reason: "disabled" | "protocol-not-enabled") =>
      ({
        verifyKey: ({ protocol }: { readonly protocol: string }) => {
          asked.push(protocol);
          return Effect.succeed({ ok: false, reason });
        },
      }) as unknown as ClientAccessStore["Service"];
    const validKeySecret = `fide_proj_${"0123456789abcdef"}_${"A".repeat(43)}`;
    for (const reason of ["disabled", "protocol-not-enabled"] as const) {
      const scope = yield* authenticateFideMcpRequest({
        request: makeRequest({ "x-api-key": validKeySecret }),
        environmentId: envId,
        // A key is not an OAuth session, so the fallback to session auth refuses it too.
        environmentAuth: stubEnvAuth({
          authenticateMcpClient: () => Effect.fail({ _tag: "NotASession" } as never),
        }),
        fide: stores({
          audienceStore: legacyAudience(),
          projectStore: stubProjectStore([projA]),
          clientAccessStore: denying(reason),
        }),
        hostedAppUrl: undefined,
      });
      assert.isUndefined(scope);
    }
    assert.deepEqual(asked, ["mcp", "mcp"]);
  }),
);

it.effect("refuses an OAuth grant whose granted projects were all deleted", () =>
  Effect.gen(function* () {
    const scope = yield* authenticateFideMcpRequest({
      request: makeRequest({ authorization: "Bearer token" }),
      environmentId: envId,
      environmentAuth: stubEnvAuth(),
      fide: stores({
        audienceStore: stubAudienceStore(() =>
          Effect.succeedSome({ sessionId, audience: { kind: "mcp" }, projectIds: [projA] }),
        ),
        projectStore: stubProjectStore([projB]),
      }),
      hostedAppUrl: undefined,
    });
    assert.isUndefined(scope);
  }),
);

it.effect("dies when only some of the Fide auth stores are provided", () =>
  Effect.gen(function* () {
    const exit = yield* fideMcpAuthStores({
      clientAccessStore: Option.some(noKeys),
      audienceStore: Option.none(),
      projectStore: Option.some(stubProjectStore([projA])),
    }).pipe(Effect.exit);
    assert.isTrue(exit._tag === "Failure");

    const none = yield* fideMcpAuthStores({
      clientAccessStore: Option.none(),
      audienceStore: Option.none(),
      projectStore: Option.none(),
    });
    assert.isUndefined(none);
  }),
);

it.effect("refuses a marked OAuth session whose scope record is missing", () =>
  Effect.gen(function* () {
    const sessionAuth = (scopeBound: boolean) =>
      stubEnvAuth({
        authenticateMcpClient: () =>
          Effect.succeed({
            sessionId,
            label: "Claude",
            access: "auto" as const,
            peerLink: false,
            ...(scopeBound ? { scopeBound: true as const } : {}),
          }),
      });
    const authenticate = (scopeBound: boolean) =>
      authenticateFideMcpRequest({
        request: makeRequest({ authorization: "Bearer oauth-token" }),
        environmentId: envId,
        environmentAuth: sessionAuth(scopeBound),
        fide: stores({ audienceStore: legacyAudience(), projectStore: stubProjectStore([projA]) }),
        hostedAppUrl: undefined,
      });

    // Sign-in recorded a scope for it, and that record is gone: never the whole environment.
    assert.isUndefined(yield* authenticate(true));
    // The CLI's own sessions, and sessions from before Fide recorded scopes, carry no mark.
    const unmarked = yield* authenticate(false);
    assert.isDefined(unmarked);
    assert.isUndefined(unmarked?.projectScope);
  }),
);
