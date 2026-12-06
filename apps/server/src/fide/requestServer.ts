import * as Schema from "effect/Schema";
import {
  EnvironmentRequest,
  type EnvironmentResponse,
  type ServiceResult,
  environmentClockSkewMs,
  environmentRequestLifetimeMs,
  environmentRpcStartGuardMs,
  serverStartedRecentlyCode,
} from "./contracts.ts";
import { signMessage, verifyMessage } from "./signatures.ts";

export const maxRequestBodyBytes = 1024 * 1024;
const maxRememberedNonces = 4096;
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(EnvironmentRequest), {
  onExcessProperty: "error",
});

export type OperationOutcome =
  | { ok: true; result: ServiceResult }
  | { ok: false; message: string; code?: string | undefined };

export interface RequestHandlerInput {
  readonly environmentId: string;
  readonly serverKey: string;
  readonly fideKey: string;
  readonly run: (request: EnvironmentRequest) => Promise<OperationOutcome>;
  readonly now?: () => number;
}

// Only a request signed by Fide for this environment is answered, and it runs
// once. Every answer is signed, so Fide can tell this server from anything
// else that answers at the same address.
export function createRequestHandler(input: RequestHandlerInput) {
  const now = input.now ?? Date.now;
  const startedAt = now();
  const seen = new Map<string, number>();
  return async (
    body: string,
    signature: string | undefined,
  ): Promise<{ status: number; body?: string; signature?: string }> => {
    if (Buffer.byteLength(body) > maxRequestBodyBytes) return { status: 413 };
    if (!signature || !verifyMessage(input.fideKey, body, signature)) return { status: 401 };
    let request: EnvironmentRequest;
    try {
      request = decodeRequest(body);
    } catch {
      return { status: 400 };
    }
    if (request.environmentId !== input.environmentId) return { status: 401 };
    const time = now();
    for (const [nonce, expiresAt] of seen) if (expiresAt <= time) seen.delete(nonce);
    let outcome: OperationOutcome;
    if (request.expiresAt <= time)
      outcome = {
        ok: false,
        message:
          "The request had expired by this environment's clock. Try again; if it keeps happening, the environment clock is ahead of Fide's.",
      };
    else if (request.expiresAt > time + environmentRequestLifetimeMs + environmentClockSkewMs)
      outcome = {
        ok: false,
        message:
          "The request expires later than this environment accepts. Try again; if it keeps happening, the environment clock is behind Fide's.",
      };
    else if (request.operation === "t3.rpc" && request.expiresAt < startedAt + environmentRpcStartGuardMs)
      outcome = {
        ok: false,
        code: serverStartedRecentlyCode,
        message: "The Fide server started recently. Try again in a minute.",
      };
    else if (seen.has(request.nonce))
      outcome = { ok: false, message: "This request was already handled." };
    else if (seen.size >= maxRememberedNonces)
      outcome = { ok: false, message: "The Fide server is busy. Try again shortly." };
    else {
      seen.set(request.nonce, request.expiresAt);
      outcome = await input.run(request).catch((): OperationOutcome => ({
        ok: false,
        message: "The Fide server failed unexpectedly.",
      }));
    }
    const response: EnvironmentResponse = outcome.ok
      ? {
          environmentId: input.environmentId,
          nonce: request.nonce,
          ok: true,
          result: outcome.result,
        }
      : {
          environmentId: input.environmentId,
          nonce: request.nonce,
          ok: false,
          message: outcome.message,
          ...(outcome.code !== undefined ? { code: outcome.code } : {}),
        };
    const responseBody = JSON.stringify(response);
    return {
      status: 200,
      body: responseBody,
      signature: signMessage(input.serverKey, responseBody),
    };
  };
}
