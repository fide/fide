// @effect-diagnostics nodeBuiltinImport:off -- A synchronous hash names each client's secret.
import * as NodeCrypto from "node:crypto";

import type { RelayCloudMintCredentialProofPayload } from "@t3tools/contracts/relay";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { HttpServerRequest } from "effect/http";

import { CLOUD_CONNECT_SUBJECT, type AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { deriveAuthClientMetadata } from "../auth/utils.ts";
import { CLOUD_LINKED_USER_ID } from "../cloud/config.ts";
import type { FideAccessScope, ProviderEligibilityContext } from "./providerEligibility.ts";

/**
 * Who a T3 Connect session belongs to on a `Workspace members` link. The relay signs the link's
 * owner and the connecting member into each mint proof; the owner is kept per link and the
 * caller per client proof key, which every session minted for that client is bound to. Both are
 * stamped with the link they came from, so a relink never inherits another link's identities.
 */

const OWNER_SECRET = "fide-link-owner";
const CALLER_SECRET_PREFIX = "fide-connect-caller-";

const StoredOwner = Schema.Struct({
  linkUserId: Schema.String,
  ownerUserId: Schema.NullOr(Schema.String),
});
const StoredCaller = Schema.Struct({
  linkUserId: Schema.String,
  callerUserId: Schema.String,
});
const OwnerJson = Schema.fromJsonString(StoredOwner);
const CallerJson = Schema.fromJsonString(StoredCaller);
const decodeOwner = Schema.decodeUnknownOption(OwnerJson);
const decodeCaller = Schema.decodeUnknownOption(CallerJson);
const encodeOwner = Schema.encodeSync(OwnerJson);
const encodeCaller = Schema.encodeSync(CallerJson);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

type Secrets = ServerSecretStore.ServerSecretStore["Service"];

/** The workspace subject (`workspace_<id>`, no member part) marks a `Workspace members` link. */
export function accessScopeForLink(linkUserId: string | null): FideAccessScope {
  if (linkUserId === null) return "local";
  return linkUserId.startsWith("workspace_") && !linkUserId.includes(":")
    ? "workspace_members"
    : "only_me";
}

const callerSecretName = (proofKeyThumbprint: string): string =>
  `${CALLER_SECRET_PREFIX}${NodeCrypto.createHash("sha256").update(proofKeyThumbprint).digest("hex")}`;

const readText = (secrets: Secrets, name: string) =>
  secrets
    .get(name)
    .pipe(
      Effect.map(Option.map((bytes) => textDecoder.decode(bytes))),
      Effect.map(Option.getOrNull),
    );

/** Records the owner and caller claims of a verified mint proof for `linkUserId`'s link. */
export const recordMintIdentity = Effect.fn("fide.linkIdentity.recordMintIdentity")(function* (
  secrets: Secrets,
  input: {
    readonly linkUserId: string;
    readonly proof: Pick<
      RelayCloudMintCredentialProofPayload,
      "clientProofKeyThumbprint" | "ownerUserId" | "callerUserId"
    >;
  },
) {
  if (accessScopeForLink(input.linkUserId) !== "workspace_members") return;
  const { proof, linkUserId } = input;
  yield* secrets.set(
    OWNER_SECRET,
    textEncoder.encode(encodeOwner({ linkUserId, ownerUserId: proof.ownerUserId ?? null })),
  );
  const callerName = callerSecretName(proof.clientProofKeyThumbprint);
  // A mint naming no member leaves the client without a caller, rather than a stale one.
  yield* proof.callerUserId === undefined
    ? secrets.remove(callerName)
    : secrets.set(
        callerName,
        textEncoder.encode(encodeCaller({ linkUserId, callerUserId: proof.callerUserId })),
      );
});

/** How a connection reached this server; `isLoopback` is decided where the request is seen. */
export interface FideCaller {
  readonly session: Pick<AuthenticatedSession, "subject" | "proofKeyThumbprint">;
  readonly isLoopback: boolean;
}

const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip"];

/**
 * Loopback means a person at this machine: a direct socket from 127.0.0.1 or ::1. T3 Connect
 * sessions and anything a local proxy or tunnel forwarded arrive on loopback too, so neither counts.
 */
export function fideCallerFromRequest(
  session: FideCaller["session"],
  request: HttpServerRequest.HttpServerRequest,
): FideCaller {
  const proxied = PROXY_HEADERS.some((header) => request.headers[header] !== undefined);
  const ipAddress = deriveAuthClientMetadata({ request }).ipAddress;
  return {
    session,
    isLoopback:
      session.subject !== CLOUD_CONNECT_SUBJECT &&
      !proxied &&
      ipAddress !== undefined &&
      isLocalLoopbackHost(ipAddress),
  };
}

/**
 * The caller's eligibility context, read fresh so a relink applies to the very next turn.
 * Missing or mismatched records read as no owner and no caller, which exempts no one.
 */
export const readCallerContext = Effect.fn("fide.linkIdentity.readCallerContext")(function* (
  secrets: Secrets,
  caller: FideCaller,
) {
  const linkUserId = yield* readText(secrets, CLOUD_LINKED_USER_ID);
  const accessScope = accessScopeForLink(linkUserId);
  if (accessScope !== "workspace_members" || linkUserId === null) {
    return {
      accessScope,
      ownerUserId: null,
      callerUserId: null,
      isLoopback: caller.isLoopback,
    } satisfies ProviderEligibilityContext;
  }
  const owner = decodeOwner(yield* readText(secrets, OWNER_SECRET));
  const ownerUserId =
    Option.isSome(owner) && owner.value.linkUserId === linkUserId ? owner.value.ownerUserId : null;
  let callerUserId: string | null = null;
  const thumbprint = caller.session.proofKeyThumbprint;
  if (caller.session.subject === CLOUD_CONNECT_SUBJECT && thumbprint !== undefined) {
    const stored = decodeCaller(yield* readText(secrets, callerSecretName(thumbprint)));
    if (Option.isSome(stored) && stored.value.linkUserId === linkUserId) {
      callerUserId = stored.value.callerUserId;
    }
  }
  return {
    accessScope,
    ownerUserId,
    callerUserId,
    isLoopback: caller.isLoopback,
  } satisfies ProviderEligibilityContext;
});
