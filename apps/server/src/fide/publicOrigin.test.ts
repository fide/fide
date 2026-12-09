import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { requestUrl } from "../requestUrl.ts";
import { isPublicHttpsHost } from "./publicOrigin.ts";

describe("publicOrigin / requestUrl", () => {
  const originalOrigin = process.env.FIDE_PUBLIC_ORIGIN;

  afterEach(() => {
    if (originalOrigin === undefined) {
      delete process.env.FIDE_PUBLIC_ORIGIN;
    } else {
      process.env.FIDE_PUBLIC_ORIGIN = originalOrigin;
    }
  });

  it("matches only the configured https host", () => {
    const env = { FIDE_PUBLIC_ORIGIN: "https://3773-abc.e2b.app" };
    expect(isPublicHttpsHost("3773-abc.e2b.app", env)).toBe(true);
    expect(isPublicHttpsHost("3773-ABC.E2B.APP", env)).toBe(true);
    expect(isPublicHttpsHost("127.0.0.1:3773", env)).toBe(false);
    expect(isPublicHttpsHost("other.e2b.app", env)).toBe(false);
    expect(
      isPublicHttpsHost("3773-abc.e2b.app", { FIDE_PUBLIC_ORIGIN: "http://3773-abc.e2b.app" }),
    ).toBe(false);
    expect(isPublicHttpsHost("3773-abc.e2b.app", {})).toBe(false);
  });

  it("upgrades matching host requests to https even without X-Forwarded-Proto", () => {
    process.env.FIDE_PUBLIC_ORIGIN = "https://3773-abc.e2b.app";

    const noForwarded = HttpServerRequest.fromWeb(
      new Request("http://3773-abc.e2b.app/oauth/token", {
        method: "POST",
        headers: { host: "3773-abc.e2b.app" },
      }),
    );
    expect(Option.getOrNull(requestUrl(noForwarded))?.href).toBe(
      "https://3773-abc.e2b.app/oauth/token",
    );

    const httpForwarded = HttpServerRequest.fromWeb(
      new Request("http://3773-abc.e2b.app/oauth/token", {
        method: "POST",
        headers: { host: "3773-abc.e2b.app", "x-forwarded-proto": "http" },
      }),
    );
    expect(Option.getOrNull(requestUrl(httpForwarded))?.href).toBe(
      "https://3773-abc.e2b.app/oauth/token",
    );

    const loopback = HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1:3773/ws", {
        headers: { host: "127.0.0.1:3773" },
      }),
    );
    expect(Option.getOrNull(requestUrl(loopback))?.href).toBe("http://127.0.0.1:3773/ws");
  });

  it("rewrites Fly.io Sprites relay.sprites.dev requests to FIDE_PUBLIC_ORIGIN", () => {
    process.env.FIDE_PUBLIC_ORIGIN = "https://fide-w8trrkfj75xsx3gc-b6qst.sprites.app";

    const proxied = HttpServerRequest.fromWeb(
      new Request("http://relay.sprites.dev/oauth/token?foo=1", {
        method: "POST",
        headers: { host: "relay.sprites.dev" },
      }),
    );
    expect(Option.getOrNull(requestUrl(proxied))?.href).toBe(
      "https://fide-w8trrkfj75xsx3gc-b6qst.sprites.app/oauth/token?foo=1",
    );

    const loopback = HttpServerRequest.fromWeb(
      new Request("http://127.0.0.1:8080/ws", {
        headers: { host: "127.0.0.1:8080" },
      }),
    );
    expect(Option.getOrNull(requestUrl(loopback))?.href).toBe("http://127.0.0.1:8080/ws");

    const tunnel = HttpServerRequest.fromWeb(
      new Request("http://relay.fide.work/oauth/token", {
        headers: { host: "relay.fide.work", "x-forwarded-proto": "https" },
      }),
    );
    expect(Option.getOrNull(requestUrl(tunnel))?.href).toBe("https://relay.fide.work/oauth/token");
  });

  it("keeps X-Forwarded-Proto: https working when FIDE_PUBLIC_ORIGIN is unset", () => {
    delete process.env.FIDE_PUBLIC_ORIGIN;

    const forwarded = HttpServerRequest.fromWeb(
      new Request("http://tunnel.example.test/oauth/token", {
        headers: { host: "tunnel.example.test", "x-forwarded-proto": "https" },
      }),
    );
    expect(Option.getOrNull(requestUrl(forwarded))?.href).toBe(
      "https://tunnel.example.test/oauth/token",
    );
  });
});
