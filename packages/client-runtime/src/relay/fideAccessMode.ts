import type { EnvironmentId } from "@t3tools/contracts";
import { RelayApi, type RelayClientEnvironmentAccessMode } from "@t3tools/contracts/relay";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

export class FideRelayAccessModeUrlInvalidError extends Schema.TaggedError<FideRelayAccessModeUrlInvalidError>()(
  "FideRelayAccessModeUrlInvalidError",
  { relayUrl: Schema.String },
) {
  override get message(): string {
    return `The relay URL '${this.relayUrl}' is not a secure relay URL.`;
  }
}

/**
 * Switches a linked environment between `Personal` and `Shared` on the Fide relay, in place.
 * The bearer is the owner's Fide relay token; `Shared` needs a `fide` server. The environment's
 * own server must then apply the mode (`fide.access.setMode`) so its sessions and mints match.
 */
export const setRelayEnvironmentAccessMode = Effect.fn(
  "clientRuntime.relay.setEnvironmentAccessMode",
)(function* (input: {
  readonly relayUrl: string;
  readonly bearerToken: string;
  readonly environmentId: EnvironmentId;
  readonly accessMode: RelayClientEnvironmentAccessMode;
}) {
  const baseUrl = normalizeSecureRelayUrl(input.relayUrl);
  if (baseUrl === null) {
    return yield* new FideRelayAccessModeUrlInvalidError({ relayUrl: input.relayUrl });
  }
  const client = yield* HttpApiClient.make(RelayApi, { baseUrl });
  return yield* client.fideClient.setEnvironmentAccessMode({
    headers: { authorization: `Bearer ${input.bearerToken}` },
    params: { environmentId: input.environmentId },
    payload: { accessMode: input.accessMode },
  });
});
