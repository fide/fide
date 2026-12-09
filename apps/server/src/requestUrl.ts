import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";
import { applyPublicOrigin } from "./fide/publicOrigin.ts";

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https` (Effect 4.1 stopped reading it)
 * and rewrites sandbox proxy origins via `FIDE_PUBLIC_ORIGIN` (see `applyPublicOrigin`).
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    request.headers["x-forwarded-proto"] === "https" && request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  ).pipe(Option.map((url) => applyPublicOrigin(url, request.headers)));
