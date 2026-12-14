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
 * Who a T3 Connect session belongs to on a `Shared` link. The relay signs the link's
 * owner and the connecting member into each mint proof; the owner is kept per link and the
 * caller per client proof key, which every session minted for that client is bound to. Both are
 * stamped with the link they came from, so a relink never inherits another link's identities.
 */

const OWNER_SECRET = "fide-link-owner";
const CALLER_SECRET_PREFIX = "fide-connect-caller-";
/** Upstream pairing-link session subject; kept unchanged so EnvironmentAuth renews paired sessions. */
const PAIRING_LINK_SUBJECT = "one-time-token";
/**
 * Subject for Fide-issued sandbox pairings. Non-renewable 1-hour session (upstream EnvironmentAuth
 * only renews `one-time-token`), without recording a Connect trusted device or relay tracing.
 */
export const FIDE_PAIRING_SUBJECT = "fide-pairing";

const StoredOwner = Schema.Struct({
  linkUserId: Schema.String,
  ownerUserId: Schema.NullOr(Schema.String),
});
const StoredCaller = Schema.Struct({
  linkUserId: Schema.String,
  callerUserId: Schema.String,
  membershipId: Schema.optionalKey(Schema.String),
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

/** The workspace subject (`workspace_<id>`, no member part) marks a `Shared` link. */
export function accessScopeForLink(linkUserId: string | null): FideAccessScope {
  if (linkUserId === null) return "local";
  return linkUserId.startsWith("workspace_") && !linkUserId.includes(":") ? "shared" : "personal";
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

/** Records the environment owner for a `Shared` workspace link (from relay mint or sandbox pairing). */
export const recordOwnerIdentity = Effect.fn("fide.linkIdentity.recordOwnerIdentity")(function* (
  secrets: Secrets,
  input: {
    readonly linkUserId: string;
    readonly ownerUserId: string | null;
  },
) {
  if (accessScopeForLink(input.linkUserId) !== "shared") return;
  yield* secrets.set(
    OWNER_SECRET,
    textEncoder.encode(
      encodeOwner({ linkUserId: input.linkUserId, ownerUserId: input.ownerUserId }),
    ),
  );
});

/** Records the owner and caller claims of a verified sandbox pairing request for `linkUserId`. */
export const recordPairingIdentity = Effect.fn("fide.linkIdentity.recordPairingIdentity")(
  function* (
    secrets: Secrets,
    input: {
      readonly linkUserId: string;
      readonly ownerUserId: string | null;
      readonly callerUserId: string;
      readonly proofKeyThumbprint: string;
      readonly membershipId?: string;
    },
  ) {
    if (accessScopeForLink(input.linkUserId) !== "shared") return;
    yield* recordOwnerIdentity(secrets, {
      linkUserId: input.linkUserId,
      ownerUserId: input.ownerUserId,
    });
    yield* secrets.set(
      callerSecretName(input.proofKeyThumbprint),
      textEncoder.encode(
        encodeCaller({
          linkUserId: input.linkUserId,
          callerUserId: input.callerUserId,
          ...(input.membershipId !== undefined ? { membershipId: input.membershipId } : {}),
        }),
      ),
    );
  },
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
  if (accessScopeForLink(input.linkUserId) !== "shared") return;
  const { proof, linkUserId } = input;
  yield* recordOwnerIdentity(secrets, { linkUserId, ownerUserId: proof.ownerUserId ?? null });
  const callerName = callerSecretName(proof.clientProofKeyThumbprint);
  // A mint naming no member leaves the client without a caller, rather than a stale one.
  yield* proof.callerUserId === undefined
    ? secrets.remove(callerName)
    : secrets.set(
        callerName,
        textEncoder.encode(encodeCaller({ linkUserId, callerUserId: proof.callerUserId })),
      );
});

/** Sessions a workspace member opens: relay (T3 Connect) mints and direct sandbox pairings. */
export const isMemberSession = (subject: string): boolean =>
  subject === CLOUD_CONNECT_SUBJECT ||
  subject === FIDE_PAIRING_SUBJECT ||
  subject === PAIRING_LINK_SUBJECT;

/** The relay link's subject, and the owner record a relay mint or direct sandbox pairing left. */
export const readLinkRecord = Effect.fn("fide.linkIdentity.readLinkRecord")(function* (
  secrets: Secrets,
) {
  const relayLinkUserId = yield* readText(secrets, CLOUD_LINKED_USER_ID);
  const owner = Option.getOrNull(decodeOwner(yield* readText(secrets, OWNER_SECRET)));
  return { relayLinkUserId, owner };
});

/**
 * Points this server at `linkUserId` owned by `ownerUserId`. The relay link's subject moves with it
 * only when the server is relay-linked, since mint proofs must name the link's current subject.
 */
export const writeLinkRecord = Effect.fn("fide.linkIdentity.writeLinkRecord")(function* (
  secrets: Secrets,
  input: {
    readonly linkUserId: string;
    readonly ownerUserId: string;
    readonly relayLinked: boolean;
  },
) {
  if (input.relayLinked) {
    yield* secrets.set(CLOUD_LINKED_USER_ID, textEncoder.encode(input.linkUserId));
  }
  yield* secrets.set(
    OWNER_SECRET,
    textEncoder.encode(
      encodeOwner({ linkUserId: input.linkUserId, ownerUserId: input.ownerUserId }),
    ),
  );
});

/** The member recorded for a client proof key, with the link it was recorded for. */
export const readCallerRecord = (secrets: Secrets, proofKeyThumbprint: string) =>
  readText(secrets, callerSecretName(proofKeyThumbprint)).pipe(Effect.map(decodeCaller));

export const recordCaller = (
  secrets: Secrets,
  input: {
    readonly proofKeyThumbprint: string;
    readonly linkUserId: string;
    readonly callerUserId: string;
    readonly membershipId?: string;
  },
) =>
  secrets.set(
    callerSecretName(input.proofKeyThumbprint),
    textEncoder.encode(
      encodeCaller({
        linkUserId: input.linkUserId,
        callerUserId: input.callerUserId,
        ...(input.membershipId !== undefined ? { membershipId: input.membershipId } : {}),
      }),
    ),
  );

export const forgetCaller = (secrets: Secrets, proofKeyThumbprint: string) =>
  secrets.remove(callerSecretName(proofKeyThumbprint));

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
      session.subject !== FIDE_PAIRING_SUBJECT &&
      process.env.FIDE_CONTROL_ACTIVE !== "true" &&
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
  const rawLinkUserId = yield* readText(secrets, CLOUD_LINKED_USER_ID);
  const owner = decodeOwner(yield* readText(secrets, OWNER_SECRET));
  // A sandbox paired directly over HTTPS before relay linking still carries its owner record.
  const effectiveLinkUserId =
    rawLinkUserId ??
    (isMemberSession(caller.session.subject) && Option.isSome(owner) ? owner.value.linkUserId : null);
  const accessScope = accessScopeForLink(effectiveLinkUserId);
  if (accessScope !== "shared" || effectiveLinkUserId === null) {
    return {
      accessScope,
      ownerUserId: null,
      callerUserId: null,
      isLoopback: caller.isLoopback,
    } satisfies ProviderEligibilityContext;
  }
  const ownerUserId =
    Option.isSome(owner) && owner.value.linkUserId === effectiveLinkUserId
      ? owner.value.ownerUserId
      : null;
  let callerUserId: string | null = null;
  const thumbprint = caller.session.proofKeyThumbprint;
  if (isMemberSession(caller.session.subject) && thumbprint !== undefined) {
    const stored = decodeCaller(yield* readText(secrets, callerSecretName(thumbprint)));
    if (Option.isSome(stored) && stored.value.linkUserId === effectiveLinkUserId) {
      callerUserId = stored.value.callerUserId;
    }
  }
  return {
    accessScope,
    ownerUserId,
    callerUserId,
    // A session bound to a recorded workspace caller is never a local loopback session.
    isLoopback: caller.isLoopback && callerUserId === null,
  } satisfies ProviderEligibilityContext;
});
