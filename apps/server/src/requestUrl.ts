import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";
import { isPublicHttpsHost } from "./fide/publicOrigin.ts";

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https`. Effect 4.1
 * stopped reading it, but TLS-terminating proxies in front of the server
 * (Tailscale Serve, tunnels) rely on it for OAuth, DPoP and pairing URLs. Proxies that do not
 * send it (E2B) are recognized by their host matching the configured `FIDE_PUBLIC_ORIGIN`
 * (see `isPublicHttpsHost`).
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    (request.headers["x-forwarded-proto"] === "https" ||
      isPublicHttpsHost(request.headers.host)) &&
      request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );
