import type { AuthSessionId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CLOUD_CONNECT_SUBJECT } from "../auth/EnvironmentAuth.ts";
import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import type * as SessionStore from "../auth/SessionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ExternalTurnRegistry } from "./client/ExternalTurnRegistry.ts";
import {
  FIDE_PAIRING_SUBJECT,
  accessScopeForLink,
  forgetCaller,
  isMemberSession,
  readCallerRecord,
  readLinkRecord,
  recordCaller,
  writeLinkRecord,
} from "./linkIdentity.ts";
import type { AccessRevokeMemberInput, AccessSetModeInput } from "./contracts.ts";
import {
  providerEligibilityExemption,
  type ProviderEligibilityContext,
} from "./providerEligibility.ts";
import type { OperationOutcome } from "./requestServer.ts";

// Applied after the relay moves the link, so mint proofs, the provider guard and eligibility follow
// at once. Revoked sessions close their sockets (ws.ts races each on `awaitInvalidation`).

export type FideAccessMode = "personal" | "shared";

export class FideAccessModeError extends Schema.TaggedError<FideAccessModeError>()(
  "FideAccessModeError",
  { message: Schema.String },
) {}

export interface AccessModeServices {
  readonly secrets: ServerSecretStore.ServerSecretStore["Service"];
  readonly sessions: SessionStore.SessionStore["Service"];
  readonly environmentAuth: EnvironmentAuth.EnvironmentAuth["Service"];
  readonly externalTurnRegistry?: ExternalTurnRegistry["Service"];
}

/**
 * Separate from `session:<id>` so plain 1-hour session expiry does not interrupt an active turn
 * via `SessionStore.streamChanges`; only confirmed revocations and Personal switches call
 * `interruptForCredential` with this key.
 */
export const wsSessionCredentialId = (sessionId: AuthSessionId): string =>
  `ws-session:${sessionId}`;

export const trackWsSessionRuns = (
  sessionId: AuthSessionId,
  runs: ReadonlyArray<{
    readonly projectId?: ProjectId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }>,
): Effect.Effect<void> =>
  runs.length === 0
    ? Effect.void
    : Effect.gen(function* () {
        const registryOpt = yield* Effect.serviceOption(ExternalTurnRegistry);
        if (Option.isNone(registryOpt)) return;
        const threadManagementOpt = yield* Effect.serviceOption(
          ThreadManagement.ThreadManagementService,
        );
        for (const run of runs) {
          let projectId = run.projectId;
          if (projectId === undefined && Option.isSome(threadManagementOpt)) {
            const records = yield* threadManagementOpt.value
              .getThreadRecords(run.threadId, [])
              .pipe(Effect.option);
            if (Option.isSome(records)) projectId = records.value.thread.projectId;
          }
          if (projectId === undefined) continue;
          yield* registryOpt.value.trackRunUntilEnded(
            {
              credentialId: wsSessionCredentialId(sessionId),
              projectId,
              threadId: run.threadId,
              runId: run.runId,
            },
            Effect.void,
          );
        }
      }).pipe(Effect.ignore);

const interruptRevokedWsSessions = (
  registry: ExternalTurnRegistry["Service"] | undefined,
  sessionIds: ReadonlyArray<AuthSessionId>,
): Effect.Effect<void> =>
  registry === undefined || sessionIds.length === 0
    ? Effect.void
    : Effect.forEach(
        sessionIds,
        (sessionId) =>
          registry.interruptForCredential(wsSessionCredentialId(sessionId)).pipe(Effect.ignore),
        { discard: true },
      );

const reject = (message: string) => Effect.fail(new FideAccessModeError({ message }));

const workspaceOfMember = (memberUserId: string): string | null =>
  /^(workspace_[^:]+):user_[^:]+$/.exec(memberUserId)?.[1] ?? null;

/** The member who owns the link this server answers for; null when it has no owner on record. */
export const currentLinkOwner = Effect.fn("fide.accessMode.currentLinkOwner")(function* (
  secrets: AccessModeServices["secrets"],
) {
  const { relayLinkUserId, owner } = yield* readLinkRecord(secrets);
  const linkUserId = relayLinkUserId ?? owner?.linkUserId ?? null;
  switch (accessScopeForLink(linkUserId)) {
    case "personal":
      return linkUserId;
    case "shared":
      return owner !== null && owner.linkUserId === linkUserId ? owner.ownerUserId : null;
    case "local":
      return null;
  }
});

/**
 * Applies `accessMode` for `ownerUserId` (`workspace_<id>:user_<id>`). Unsharing revokes each
 * member session not proven to be the owner's: a recorded teammate, or a relay session with no
 * recorded caller while the link was `Shared`. Sharing records every existing member session as
 * the owner's, since only the owner could open one on a `Personal` link.
 */
export const setEnvironmentAccessMode = Effect.fn("fide.accessMode.set")(function* (
  services: AccessModeServices,
  input: { readonly accessMode: FideAccessMode; readonly ownerUserId: string },
) {
  const { secrets, sessions, environmentAuth } = services;
  const { accessMode, ownerUserId } = input;
  const workspaceUserId = workspaceOfMember(ownerUserId);
  if (workspaceUserId === null) {
    return yield* reject(`"${ownerUserId}" is not a Fide workspace member.`);
  }
  const { relayLinkUserId, owner } = yield* readLinkRecord(secrets);
  const currentLinkUserId = relayLinkUserId ?? owner?.linkUserId ?? null;
  if (
    currentLinkUserId !== null &&
    currentLinkUserId !== workspaceUserId &&
    currentLinkUserId !== ownerUserId
  ) {
    return yield* reject("This environment is linked to a different workspace or owner.");
  }
  if (
    currentLinkUserId === workspaceUserId &&
    owner?.linkUserId === workspaceUserId &&
    owner.ownerUserId !== null &&
    owner.ownerUserId !== ownerUserId
  ) {
    return yield* reject("This environment belongs to another workspace member.");
  }
  const wasShared = currentLinkUserId === workspaceUserId;

  const teammateKeys = new Map<string, number>();
  const unkeyedTeammates: Array<AuthSessionId> = [];
  const revokedSessionIds: Array<AuthSessionId> = [];
  for (const session of yield* sessions.listActive()) {
    if (!isMemberSession(session.subject)) continue;
    const thumbprint = Option.getOrUndefined(
      yield* sessions.proofKeyThumbprintOf(session.sessionId),
    );
    if (accessMode === "shared") {
      if (!wasShared && thumbprint !== undefined) {
        yield* recordCaller(secrets, {
          proofKeyThumbprint: thumbprint,
          linkUserId: workspaceUserId,
          callerUserId: ownerUserId,
        });
      }
      continue;
    }
    const caller =
      thumbprint === undefined ? Option.none() : yield* readCallerRecord(secrets, thumbprint);
    const callerUserId =
      Option.isSome(caller) && caller.value.linkUserId === workspaceUserId
        ? caller.value.callerUserId
        : null;
    const teammate =
      callerUserId !== null
        ? callerUserId !== ownerUserId
        : wasShared &&
          (session.subject === CLOUD_CONNECT_SUBJECT || session.subject === FIDE_PAIRING_SUBJECT);
    if (!teammate) continue;
    revokedSessionIds.push(session.sessionId);
    if (thumbprint === undefined) unkeyedTeammates.push(session.sessionId);
    else teammateKeys.set(thumbprint, (teammateKeys.get(thumbprint) ?? 0) + 1);
  }

  // Revoked before the link record moves, so a failure leaves the mode unchanged for a retry.
  let revokedSessions = 0;
  for (const sessionId of unkeyedTeammates) {
    if (yield* environmentAuth.revokeSession(sessionId)) revokedSessions += 1;
  }
  for (const [thumbprint, count] of teammateKeys) {
    // Takes the device's trust too, so it can't mint itself a new session.
    yield* environmentAuth.revokeConnectDevice(thumbprint);
    yield* forgetCaller(secrets, thumbprint);
    revokedSessions += count;
  }
  yield* interruptRevokedWsSessions(services.externalTurnRegistry, revokedSessionIds);

  yield* writeLinkRecord(secrets, {
    linkUserId: accessMode === "shared" ? workspaceUserId : ownerUserId,
    ownerUserId,
    relayLinked: relayLinkUserId !== null,
  });
  yield* Effect.logInfo("fide.access.modeChanged", { accessMode, revokedSessions });
  return { revokedSessions };
});

/**
 * Revokes sessions and device trust for one removed workspace member on a Shared host.
 * Leaves owner, other teammates, independent local pairings and newer memberships untouched.
 */
export const revokeWorkspaceMember = Effect.fn("fide.accessMode.revokeMember")(function* (
  services: AccessModeServices,
  input: AccessRevokeMemberInput,
) {
  const { secrets, sessions, environmentAuth } = services;
  const { workspaceUserId, memberUserId, membershipId } = input;
  if (accessScopeForLink(workspaceUserId) !== "shared") {
    return yield* reject(`"${workspaceUserId}" is not a Shared workspace subject.`);
  }
  if (workspaceOfMember(memberUserId) !== workspaceUserId) {
    return yield* reject(`"${memberUserId}" does not belong to "${workspaceUserId}".`);
  }
  const { relayLinkUserId, owner } = yield* readLinkRecord(secrets);
  const currentLinkUserId = relayLinkUserId ?? owner?.linkUserId ?? null;
  if (currentLinkUserId !== null && currentLinkUserId !== workspaceUserId) {
    return yield* reject("This environment is not Shared with that workspace.");
  }

  const memberKeys = new Map<string, number>();
  const revokedSessionIds: Array<AuthSessionId> = [];
  for (const session of yield* sessions.listActive()) {
    if (!isMemberSession(session.subject)) continue;
    const thumbprint = Option.getOrUndefined(
      yield* sessions.proofKeyThumbprintOf(session.sessionId),
    );
    if (thumbprint === undefined) continue;
    const caller = yield* readCallerRecord(secrets, thumbprint);
    if (Option.isNone(caller)) continue;
    if (caller.value.linkUserId !== workspaceUserId || caller.value.callerUserId !== memberUserId) {
      continue;
    }
    // If a stale push names an older membershipId while this session carries a newer one, leave it alone.
    if (
      membershipId !== undefined &&
      caller.value.membershipId !== undefined &&
      caller.value.membershipId !== membershipId
    ) {
      continue;
    }
    revokedSessionIds.push(session.sessionId);
    memberKeys.set(thumbprint, (memberKeys.get(thumbprint) ?? 0) + 1);
  }

  let revokedSessions = 0;
  for (const [thumbprint, count] of memberKeys) {
    yield* environmentAuth.revokeConnectDevice(thumbprint);
    yield* forgetCaller(secrets, thumbprint);
    revokedSessions += count;
  }
  yield* interruptRevokedWsSessions(services.externalTurnRegistry, revokedSessionIds);
  yield* Effect.logInfo("fide.access.memberRevoked", {
    workspaceUserId,
    revokedSessions,
  });
  return { revokedSessions };
});

/** `fide.access.setMode` for a connected client: the owner (or someone at the machine) only. */
export const setEnvironmentAccessModeAsCaller = Effect.fn("fide.accessMode.setAsCaller")(function* (
  services: AccessModeServices,
  context: ProviderEligibilityContext,
  accessMode: FideAccessMode,
) {
  if (providerEligibilityExemption(context) === null) {
    return yield* reject("Only this environment's owner can change who can access it.");
  }
  const ownerUserId = yield* currentLinkOwner(services.secrets);
  if (ownerUserId === null) {
    return yield* reject("This environment has no Fide workspace owner on record.");
  }
  return yield* setEnvironmentAccessMode(services, { accessMode, ownerUserId });
});

/** The control plane's `access.setMode` operation; Convex sends it after moving the relay link. */
export const runAccessSetModeOperation = (
  services: AccessModeServices,
  input: AccessSetModeInput,
): Effect.Effect<OperationOutcome> =>
  setEnvironmentAccessMode(services, input).pipe(
    Effect.tapError((cause) =>
      cause._tag === "FideAccessModeError"
        ? Effect.void
        : Effect.logError("Failed to change this environment's access mode.", cause),
    ),
    Effect.map(({ revokedSessions }): OperationOutcome => ({
      ok: true,
      result: { operation: "access.setMode", revokedSessions },
    })),
    Effect.catch((cause) =>
      Effect.succeed<OperationOutcome>({
        ok: false,
        message:
          cause._tag === "FideAccessModeError"
            ? cause.message
            : "Could not change who can access this environment.",
      }),
    ),
  );

/** The control plane's `access.revokeMember` one-shot push after a member leaves or is removed. */
export const runAccessRevokeMemberOperation = (
  services: AccessModeServices,
  input: AccessRevokeMemberInput,
): Effect.Effect<OperationOutcome> =>
  revokeWorkspaceMember(services, input).pipe(
    Effect.tapError((cause) =>
      cause._tag === "FideAccessModeError"
        ? Effect.void
        : Effect.logError("Failed to revoke removed workspace member.", cause),
    ),
    Effect.map(({ revokedSessions }): OperationOutcome => ({
      ok: true,
      result: { operation: "access.revokeMember", revokedSessions },
    })),
    Effect.catch((cause) =>
      Effect.succeed<OperationOutcome>({
        ok: false,
        message:
          cause._tag === "FideAccessModeError"
            ? cause.message
            : "Could not revoke workspace member access on this environment.",
      }),
    ),
  );
