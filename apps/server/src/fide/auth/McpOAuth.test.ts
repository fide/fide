import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { type EnvironmentCloudLinkStateResult, EnvironmentHttpApi } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Schema from "effect/Schema";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../../auth/http.ts";
import * as McpOAuth from "../../auth/McpOAuth.ts";
import * as McpOAuthHttp from "../../auth/mcpOAuthHttp.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CloudLink from "../../cloud/CloudLink.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerHttp from "../../http.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { OAuthAudienceStore, type OAuthGrantRecord } from "./OAuthAudienceStore.ts";

/** A service double holding only the members a test reaches. */
const stub = <I, S>(service: Context.Key<I, S>, implementation: Partial<S>): Layer.Layer<I> =>
  Layer.succeed(service, implementation as S);

class AuthTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.auth)
  .add(EnvironmentHttpApi.groups.mcpOAuth) {}

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-oauth-test-" });
const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const notLinked: EnvironmentCloudLinkStateResult = {
  linked: false,
  cloudUserId: null,
  relayUrl: null,
  relayIssuer: null,
  publishAgentActivity: false,
};
const makeLayerRoutes = (
  capture: (auth: EnvironmentAuth.EnvironmentAuth["Service"]) => void,
  audienceStore?: OAuthAudienceStore["Service"],
) =>
  Layer.mergeAll(
    Layer.effectDiscard(
      EnvironmentAuth.EnvironmentAuth.pipe(Effect.tap((auth) => Effect.sync(() => capture(auth)))),
    ),
    HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(
        McpOAuthHttp.layer.pipe(
          Layer.provide(
            audienceStore === undefined
              ? McpOAuth.layer
              : McpOAuth.layer.pipe(
                  Layer.provide(Layer.succeed(OAuthAudienceStore, audienceStore)),
                ),
          ),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(stub(CloudLink.CloudLink, { linkState: () => Effect.succeed(notLinked) })),
        ),
      ),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(ServerHttp.layerApiBodyLimit),
    ),
  ).pipe(
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ORIGIN = "https://box.example.ts.net";
const REDIRECT = "http://localhost/callback";
const verifier = "a".repeat(43) + "-verifier-for-tests";
const challenge = "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c";

const at = (path: string, init?: RequestInit) =>
  new Request(`http://127.0.0.1${path}`, {
    ...init,
    headers: { host: "box.example.ts.net", "x-forwarded-proto": "https", ...init?.headers },
  });
const form = (body: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(body).toString(),
});

type Handler = (request: Request) => Effect.Effect<Response>;

const withRoutes = <A, E>(
  use: (handler: Handler, auth: EnvironmentAuth.EnvironmentAuth["Service"]) => Effect.Effect<A, E>,
  audienceStore?: OAuthAudienceStore["Service"],
) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const context = Context.make(SecureRandom.SecureRandom, random);
    let routerAuth: EnvironmentAuth.EnvironmentAuth["Service"] | undefined;
    const layerRoutes = makeLayerRoutes((auth) => {
      routerAuth = auth;
    }, audienceStore);
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (web) =>
        Effect.gen(function* () {
          const handler: Handler = (request) => Effect.promise(() => web.handler(request, context));
          yield* handler(at("/.well-known/oauth-authorization-server"));
          return yield* use(handler, routerAuth!);
        }),
      (web) => Effect.promise(() => web.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const json = <A>(response: Response) => Effect.promise(() => response.json() as Promise<A>);

const postJson = (path: string, body: unknown) =>
  at(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: encodeJson(body),
  });

const decide = (
  handler: Handler,
  authorization: Record<string, string>,
  decision: Record<string, string>,
) =>
  handler(postJson("/oauth/mcp/decision", { authorization, decision })).pipe(
    Effect.flatMap((response) =>
      json<{ redirectTo?: string; message?: string }>(response).pipe(
        Effect.map((payload) => ({ status: response.status, ...payload })),
      ),
    ),
  );

const registeredClientId = (handler: Handler) =>
  handler(
    at("/oauth/mcp/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encodeJson({
        client_name: "Claude Code",
        redirect_uris: [REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none",
      }),
    }),
  ).pipe(
    Effect.flatMap((response) => json<{ client_id: string }>(response)),
    Effect.map((body) => body.client_id),
  );

const authorizeParams = (clientId: string, redirect = "http://localhost:51234/callback") => ({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirect,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "state-1",
  resource: `${ORIGIN}/mcp`,
});

// Signs in with a pairing code and returns the client the issued token authenticates as.
const signIn = (handler: Handler, auth: EnvironmentAuth.EnvironmentAuth["Service"]) =>
  Effect.gen(function* () {
    const clientId = yield* registeredClientId(handler);
    const pairing = yield* auth.issuePairingCredential();
    const params = authorizeParams(clientId);
    const approved = yield* decide(handler, params, {
      _tag: "pairing-code",
      access: "auto",
      code: pairing.credential,
    });
    expect(approved.status).toBe(200);
    const code = new URL(approved.redirectTo!).searchParams.get("code")!;

    const tokenResponse = yield* handler(
      at(
        "/oauth/mcp/token",
        form({
          grant_type: "authorization_code",
          code,
          redirect_uri: params.redirect_uri,
          client_id: clientId,
          code_verifier: verifier,
          resource: `${ORIGIN}/mcp`,
        }),
      ),
    );
    expect(tokenResponse.status).toBe(200);
    const { access_token: accessToken } = (yield* json<unknown>(tokenResponse)) as {
      access_token: string;
    };

    return yield* auth.authenticateMcpClient(
      HttpServerRequest.fromWeb(
        at("/mcp", { headers: { authorization: `Bearer ${accessToken}` } }),
      ),
    );
  });

it.live("leaves OAuth sessions unbound when OAuthAudienceStore is not provided", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const client = yield* signIn(handler, auth);
      expect(client).toMatchObject({ label: "Claude Code", access: "auto" });
      expect(client.scopeBound).toBeUndefined();
    }),
  ),
);

it.live(
  "marks OAuth sessions scopeBound and records their audience when OAuthAudienceStore is provided",
  () => {
    const recorded: Array<OAuthGrantRecord> = [];
    const audienceStore = {
      record: (entry: OAuthGrantRecord) =>
        Effect.sync(() => {
          recorded.push(entry);
        }),
      get: () => Effect.succeedNone,
      list: () => Effect.succeed(recorded),
      remove: () => Effect.void,
      retainProjects: () => Effect.void,
    } satisfies OAuthAudienceStore["Service"];

    return withRoutes(
      (handler, auth) =>
        Effect.gen(function* () {
          const client = yield* signIn(handler, auth);
          expect(client.scopeBound).toBe(true);
          expect(recorded).toEqual([
            {
              sessionId: client.sessionId,
              audience: { kind: "mcp" },
              projectIds: null,
            },
          ]);
        }),
      audienceStore,
    );
  },
);
