// @effect-diagnostics nodeBuiltinImport:off -- Fide environment configuration is read from the local filesystem.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  ORCHESTRATION_PROTOCOL_VERSION,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { RpcClient, RpcSchema, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { CLOUD_CLI_DESIRED_LINK_SECRET } from "../cloud/CliState.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ServerConfig from "../config.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import {
  EnvironmentConfig,
  type EnvironmentRequest,
  FideBuild,
  type T3RpcInput,
  environmentConfigFile,
  environmentRequestPath,
  environmentSignatureHeader,
  fideBuildFile,
} from "./contracts.ts";
import { runAccessRevokeMemberOperation, runAccessSetModeOperation } from "./accessMode.ts";
import { ExternalTurnRegistry } from "./client/ExternalTurnRegistry.ts";
import { FIDE_PAIRING_SUBJECT, recordPairingIdentity } from "./linkIdentity.ts";
import { createRequestHandler, type OperationOutcome } from "./requestServer.ts";
import {
  createSpriteActivityLease,
  createSpriteTaskClient,
  hasSpriteTaskSocket,
} from "./spriteTasks.ts";
import { createSandboxActivityTracker, SandboxActivity } from "./SandboxActivity.ts";

export const FIDE_CONTROL_ACTIVE_ENV = "FIDE_CONTROL_ACTIVE";
const CLOUD_CLI_OAUTH_TOKEN_SECRET = "cloud-cli-oauth-token";
const rpcCallTimeoutMs = 30_000;
const maxRpcResponseBytes = 4 * 1024 * 1024;

export class FideControlServerError extends Schema.TaggedError<
  FideControlServerError,
  { readonly brand: unique symbol }
>()("FideControlServerError", { message: Schema.String }) {}

export const fideControlActiveConfig = Config.Boolean(FIDE_CONTROL_ACTIVE_ENV).pipe(
  Config.withDefault(false),
);

const decodeConfig = Schema.decodeUnknownSync(Schema.fromJsonString(EnvironmentConfig));
const decodeBuild = Schema.decodeUnknownSync(Schema.fromJsonString(FideBuild));

// The packed server's chunks sit flat in `dist/`, so the build file is one level up.
export async function readFideBuild(
  file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", fideBuildFile),
): Promise<FideBuild | undefined> {
  let contents: string;
  try {
    contents = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return decodeBuild(contents);
  } catch {
    throw new Error(`The build description at ${file} is invalid.`);
  }
}

export function environmentStateDirectory(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const configured = env.FIDE_STATE_DIR;
  if (configured && !path.isAbsolute(configured)) {
    throw new Error("FIDE_STATE_DIR must be an absolute path.");
  }
  return configured || path.join(os.homedir(), ".fide", "environment");
}

export async function readFideSettings(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const state = environmentStateDirectory(env);
  const file = path.join(state, environmentConfigFile);
  let contents: string;
  try {
    contents = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `No environment configuration at ${file}. Fide writes it when it sets up an environment.`,
      );
    }
    throw error;
  }
  let config: EnvironmentConfig;
  try {
    config = decodeConfig(contents);
  } catch {
    throw new Error(`The environment configuration at ${file} is invalid.`);
  }
  await fs.mkdir(state, { recursive: true, mode: 0o700 });
  return {
    config,
    state,
  } as const;
}

export const rpcFailureCodes = [
  "t3_rpc_unknown_method",
  "t3_rpc_streaming_unsupported",
  "t3_rpc_invalid_payload",
  "t3_rpc_timeout",
  "t3_rpc_unauthenticated",
  "t3_rpc_protocol_mismatch",
  "t3_rpc_socket_dropped",
  "t3_rpc_unavailable",
  "t3_rpc_t3_defect",
  "t3_rpc_response_invalid",
  "t3_rpc_response_too_large",
] as const;
export type RpcFailureCode = (typeof rpcFailureCodes)[number];

interface RpcFailure {
  readonly ok: false;
  readonly code: RpcFailureCode;
  readonly message: string;
}

const rpcFailure = (code: RpcFailureCode, message: string): RpcFailure => ({
  ok: false,
  code,
  message,
});

const messageOf = (cause: unknown): string =>
  cause instanceof Error
    ? cause.message
    : Predicate.hasProperty(cause, "message") && typeof cause.message === "string"
      ? cause.message
      : String(cause);

export function classifyTransportFailure(error: unknown): RpcFailure {
  if (!Predicate.isTagged(error, "RpcClientError") || !Predicate.hasProperty(error, "reason")) {
    return rpcFailure("t3_rpc_unavailable", `Could not reach T3 (${messageOf(error)}).`);
  }
  const reason = error.reason;
  if (Predicate.isTagged(reason, "SocketOpenError")) {
    const text = messageOf(Predicate.hasProperty(reason, "cause") ? reason.cause : reason);
    if (/\b426\b/.test(text)) {
      return rpcFailure(
        "t3_rpc_protocol_mismatch",
        `T3 does not speak orchestration protocol ${ORCHESTRATION_PROTOCOL_VERSION} (${text}).`,
      );
    }
    if (/\b40[13]\b/.test(text)) {
      return rpcFailure("t3_rpc_unauthenticated", `T3 refused the service session (${text}).`);
    }
    return rpcFailure("t3_rpc_unavailable", `Could not open the T3 connection (${text}).`);
  }
  if (
    Predicate.isTagged(reason, "SocketCloseError") ||
    Predicate.isTagged(reason, "SocketReadError") ||
    Predicate.isTagged(reason, "SocketWriteError")
  ) {
    return rpcFailure("t3_rpc_socket_dropped", `The T3 connection dropped (${messageOf(reason)}).`);
  }
  return rpcFailure("t3_rpc_unavailable", `The T3 connection failed (${messageOf(error)}).`);
}

export function validateRpcRequest(input: T3RpcInput) {
  const rpc = WsRpcGroup.requests.get(input.method);
  if (!rpc) {
    return Effect.succeed(
      rpcFailure("t3_rpc_unknown_method", `T3 has no RPC method "${input.method}".`),
    );
  }
  if (RpcSchema.isStreamSchema(rpc.successSchema)) {
    return Effect.succeed(
      rpcFailure(
        "t3_rpc_streaming_unsupported",
        `streaming methods are not supported ("${input.method}").`,
      ),
    );
  }
  return Schema.decodeUnknownEffect(Schema.toCodecJson(rpc.payloadSchema))(input.payload).pipe(
    Effect.map((payload) => ({ ok: true as const, rpc, payload })),
    Effect.catch((cause) =>
      Effect.succeed(
        rpcFailure(
          "t3_rpc_invalid_payload",
          `Invalid payload for "${input.method}": ${messageOf(cause)}`,
        ),
      ),
    ),
  );
}

// Removes the one-time creator relay JWT once startup reconciliation finishes linking,
// so no expired user token lingers on disk and shutdown never warns trying to refresh it.
const cleanupRelaySeedOnceLinked = Effect.gen(function* () {
  const cloudLink = yield* CloudLink.CloudLink;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const hasSeed = Option.isSome(yield* secrets.get(CLOUD_CLI_OAUTH_TOKEN_SECRET));
  if (!hasSeed) return;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const state = yield* cloudLink.linkState().pipe(
      Effect.tapError((error) => Effect.logWarning("Could not read the relay link state.", error)),
      Effect.orElseSucceed(() => null),
    );
    if (state?.linked && !state.linkRevoked) {
      for (const name of [CLOUD_CLI_OAUTH_TOKEN_SECRET, CLOUD_CLI_DESIRED_LINK_SECRET]) {
        yield* secrets.remove(name).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(`Could not clear relay seed secret ${name}.`, error),
          ),
          Effect.ignore,
        );
      }
      yield* Effect.logInfo("Fide sandbox relay link confirmed; cleared one-time relay seed.");
      return;
    }
    yield* Effect.sleep(Duration.seconds(2));
  }
}).pipe(
  Effect.tapCause((cause) => Effect.logWarning("Could not clear the one-time relay seed.", cause)),
  Effect.ignore,
);

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const active = yield* fideControlActiveConfig;
    if (!active) return;

    const settings = yield* Effect.tryPromise({
      try: () => readFideSettings(),
      catch: (cause) =>
        new FideControlServerError({
          message: cause instanceof Error ? cause.message : "Could not read Fide settings.",
        }),
    });
    const build = yield* Effect.tryPromise({
      try: () => readFideBuild(),
      catch: (cause) =>
        new FideControlServerError({
          message:
            cause instanceof Error ? cause.message : "Could not read the Fide build description.",
        }),
    });
    const buildStatus = build ? { build } : {};
    const httpServer = yield* HttpServer.HttpServer;
    const serverConfig = yield* ServerConfig.ServerConfig;
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const sessions = yield* SessionStore.SessionStore;
    const externalTurnRegistry = Option.getOrUndefined(
      yield* Effect.serviceOption(ExternalTurnRegistry),
    );
    const accessModeServices = {
      secrets,
      sessions,
      environmentAuth,
      ...(externalTurnRegistry ? { externalTurnRegistry } : {}),
    };

    const listenPort =
      httpServer.address._tag === "InetAddressV4" || httpServer.address._tag === "InetAddressV6"
        ? httpServer.address.port
        : serverConfig.port;

    let currentSession:
      | {
          readonly sessionId: EnvironmentAuth.IssuedBearerSession["sessionId"];
          readonly token: string;
          readonly expiresAt: number;
        }
      | undefined;
    const sessionMutex = yield* Semaphore.make(1);

    const getControlToken = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (currentSession && currentSession.expiresAt > now + 60_000) {
        return currentSession.token;
      }
      const issued = yield* environmentAuth.issueSession({
        ttl: Duration.hours(24),
        subject: "fide-control",
        label: "Fide server",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      if (currentSession) {
        yield* environmentAuth.revokeSession(currentSession.sessionId).pipe(Effect.ignore);
      }
      currentSession = {
        sessionId: issued.sessionId,
        token: issued.token,
        expiresAt: DateTime.toEpochMillis(issued.expiresAt),
      };
      return issued.token;
    }).pipe(sessionMutex.withPermit, Effect.uninterruptible);

    yield* Effect.addFinalizer(() =>
      currentSession
        ? environmentAuth.revokeSession(currentSession.sessionId).pipe(Effect.ignore)
        : Effect.void,
    );

    const wsLayer = (bearer: string) =>
      RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
        Layer.provide(
          Layer.merge(
            Socket.layerWebSocket(
              `ws://127.0.0.1:${listenPort}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}`,
              { headers: { Authorization: `Bearer ${bearer}` } },
            ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
            RpcSerialization.layerJson,
          ),
        ),
      );

    type AnyCall = (payload: unknown) => Effect.Effect<unknown, object>;

    const handleOperation = (request: EnvironmentRequest): Effect.Effect<OperationOutcome> => {
      switch (request.operation) {
        case "status":
          return getControlToken.pipe(
            Effect.flatMap((bearer) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const client = yield* RpcClient.make(WsRpcGroup);
                  yield* client["server.probe"]({});
                  return {
                    ok: true as const,
                    result: {
                      operation: "status" as const,
                      status: {
                        state: "available" as const,
                        transportConnected: true,
                        authenticated: true,
                        ...buildStatus,
                        activity: sandboxActivity.snapshot(),
                      },
                    },
                  };
                }),
              ).pipe(Effect.provide(wsLayer(bearer))),
            ),
            Effect.timeout(Duration.seconds(10)),
            Effect.catch((cause) =>
              Effect.succeed({
                ok: true as const,
                result: {
                  operation: "status" as const,
                  status: {
                    state: "unavailable" as const,
                    transportConnected: true,
                    authenticated: false,
                    message: messageOf(cause),
                    ...buildStatus,
                  },
                },
              }),
            ),
          );

        case "pairing.create":
          return recordPairingIdentity(secrets, {
            linkUserId: request.input.linkUserId,
            ownerUserId: request.input.ownerUserId,
            callerUserId: request.input.callerUserId,
            proofKeyThumbprint: request.input.proofKeyThumbprint,
            ...(request.input.membershipId !== undefined
              ? { membershipId: request.input.membershipId }
              : {}),
          }).pipe(
            Effect.andThen(
              environmentAuth.createPairingLink({
                ttl: Duration.minutes(5),
                scopes: AuthStandardClientScopes,
                // Non-renewable 1-hour sandbox session without Connect device trust or relay tracing.
                subject: FIDE_PAIRING_SUBJECT,
                proofKeyThumbprint: request.input.proofKeyThumbprint,
                label: "Fide pairing",
              }),
            ),
            Effect.map((link) => ({
              ok: true as const,
              result: {
                operation: "pairing.create" as const,
                pairing: {
                  credential: link.credential,
                  expiresAt: DateTime.toEpochMillis(link.expiresAt),
                },
              },
            })),
            Effect.catch((cause) =>
              Effect.succeed({
                ok: false as const,
                message: `Could not generate a T3 pairing code (${messageOf(cause)}).`,
              }),
            ),
          );

        case "access.setMode":
          return runAccessSetModeOperation(accessModeServices, request.input);

        case "access.revokeMember":
          return runAccessRevokeMemberOperation(accessModeServices, request.input);

        case "providers.list":
          return getControlToken.pipe(
            Effect.flatMap((bearer) =>
              Stream.unwrap(
                RpcClient.make(WsRpcGroup).pipe(
                  Effect.map((client) =>
                    client.subscribeServerConfig({
                      workspaceSnapshotsOnDemand: true,
                      providerCatalogsOnDemand: true,
                    }),
                  ),
                ),
              ).pipe(
                Stream.provide(wsLayer(bearer)),
                Stream.filterMap((event) =>
                  event.type === "snapshot"
                    ? Result.succeed(event.config.providers)
                    : event.type === "providerStatuses"
                      ? Result.succeed(event.payload.providers)
                      : Result.failVoid,
                ),
                Stream.map((providers) =>
                  providers.map((p) => ({
                    id: p.instanceId,
                    name: p.displayName ?? p.instanceId,
                    available: p.enabled && p.installed && p.status === "ready",
                  })),
                ),
                Stream.runHead,
              ),
            ),
            Effect.timeout(Duration.seconds(15)),
            Effect.map((head) =>
              Option.isSome(head)
                ? {
                    ok: true as const,
                    result: { operation: "providers.list" as const, providers: head.value },
                  }
                : { ok: false as const, message: "The service reported no managed provider list." },
            ),
            Effect.catch((cause) =>
              Effect.succeed({
                ok: false as const,
                message: `Authenticated T3 API providers.list failed (${messageOf(cause)}).`,
              }),
            ),
          );

        case "t3.rpc":
          return Effect.gen(function* () {
            const validated = yield* validateRpcRequest(request.input);
            if (!validated.ok) return validated;
            const { rpc, payload } = validated;

            const bearerExit = yield* Effect.exit(getControlToken);
            if (Exit.isFailure(bearerExit)) {
              return rpcFailure(
                "t3_rpc_unauthenticated",
                `Could not authenticate with T3 (${messageOf(Cause.squash(bearerExit.cause))}).`,
              );
            }

            const callExit = yield* Effect.scoped(
              Effect.gen(function* () {
                const client = yield* RpcClient.make(WsRpcGroup);
                return yield* (client as unknown as Record<string, AnyCall>)[request.input.method]!(
                  payload,
                );
              }),
            ).pipe(
              Effect.provide(wsLayer(bearerExit.value)),
              Effect.timeoutOrElse({
                duration: Duration.millis(rpcCallTimeoutMs),
                orElse: () =>
                  Effect.fail(
                    rpcFailure(
                      "t3_rpc_timeout",
                      `T3 did not answer "${request.input.method}" within ${rpcCallTimeoutMs / 1000} seconds.`,
                    ),
                  ),
              }),
              Effect.exit,
            );

            const encodeFailure = (cause: unknown) =>
              rpcFailure(
                "t3_rpc_response_invalid",
                `T3's reply to "${request.input.method}" could not be encoded as JSON: ${messageOf(cause)}`,
              );

            let outcome: { ok: true; value: unknown } | { ok: false; error: unknown } | RpcFailure;
            if (Exit.isSuccess(callExit)) {
              outcome = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(rpc.successSchema))(
                callExit.value,
              ).pipe(
                Effect.map((encoded) => ({
                  ok: true as const,
                  value: encoded === undefined ? null : encoded,
                })),
                Effect.catch((cause) => Effect.succeed(encodeFailure(cause))),
              );
            } else {
              const failure = Cause.findErrorOption(callExit.cause);
              if (Option.isNone(failure)) {
                return rpcFailure(
                  "t3_rpc_t3_defect",
                  `T3 rejected "${request.input.method}": ${messageOf(Cause.squash(callExit.cause))}`,
                );
              }
              const err = failure.value;
              if (
                typeof err === "object" &&
                err !== null &&
                "ok" in err &&
                err.ok === false &&
                "code" in err
              ) {
                return err as RpcFailure;
              }
              if (Predicate.isTagged(err, "RpcClientError")) {
                return classifyTransportFailure(err);
              }
              outcome = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(rpc.errorSchema))(
                err,
              ).pipe(
                Effect.map((encoded) => ({ ok: false as const, error: encoded })),
                Effect.catch((cause) => Effect.succeed(encodeFailure(cause))),
              );
            }

            if ("code" in outcome) return outcome;

            const encodedJson = yield* Schema.encodeUnknownEffect(
              Schema.fromJsonString(Schema.Unknown),
            )(outcome).pipe(Effect.catch((cause) => Effect.succeed(encodeFailure(cause))));
            if (typeof encodedJson !== "string") return encodedJson;

            const size = Buffer.byteLength(encodedJson);
            if (size > maxRpcResponseBytes) {
              return rpcFailure(
                "t3_rpc_response_too_large",
                `T3's reply to "${request.input.method}" is ${size} bytes, over the ${maxRpcResponseBytes} byte limit.`,
              );
            }
            return {
              ok: true as const,
              result: { operation: "t3.rpc" as const, ...outcome },
            };
          });
      }
    };

    const runtimeServices = yield* Effect.context<never>();
    const sandboxActivity = Option.getOrElse(yield* Effect.serviceOption(SandboxActivity), () =>
      createSandboxActivityTracker(),
    );
    const spriteLease = hasSpriteTaskSocket()
      ? yield* Effect.acquireRelease(
          Effect.sync(() => createSpriteActivityLease(createSpriteTaskClient())),
          (lease) => Effect.promise(() => lease.close()),
        )
      : null;

    const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
    yield* Effect.forkScoped(
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* activity.changes;
          while (true) {
            const change = yield* PubSub.take(subscription);
            sandboxActivity.setThreadActive(change.threadId, change.active);
            spriteLease?.setThreadActive(change.threadId, change.active);
          }
        }),
      ),
    );

    if (spriteLease) {
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.sleep(Duration.minutes(4)).pipe(
            Effect.andThen(Effect.sync(() => spriteLease.renew())),
          ),
        ),
      );
      yield* Effect.logInfo("Sprites Tasks API lease active on /.sprite/api.sock.");
    }

    const handle = createRequestHandler({
      ...settings.config,
      run: async (req) => {
        const endRequest = spriteLease?.beginRequest();
        try {
          return await Effect.runPromiseWith(runtimeServices)(handleOperation(req));
        } finally {
          endRequest?.();
        }
      },
    });

    yield* router.add(
      "POST",
      environmentRequestPath,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
        const header = request.headers[environmentSignatureHeader];
        const result = yield* Effect.promise(() =>
          handle(body, typeof header === "string" ? header : undefined),
        );
        return HttpServerResponse.text(result.body ?? "", {
          status: result.status,
          headers: {
            "Cache-Control": "no-store",
            ...(result.body ? { "Content-Type": "application/json" } : {}),
            ...(result.signature ? { [environmentSignatureHeader]: result.signature } : {}),
          },
        });
      }),
    );

    yield* Effect.forkScoped(cleanupRelaySeedOnceLinked);
    yield* Effect.logInfo(
      `Fide control route mounted at ${environmentRequestPath} on T3 port ${listenPort}.`,
    );
  }),
);
