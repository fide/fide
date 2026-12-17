import { describe, expect, it, vi } from "vite-plus/test";

import { parseFideAuthOptions, sameOriginSessionSignalClient } from "./createFideAuth";

const valid = {
  convexUrl: "https://example.convex.cloud",
  authBaseUrl: "https://app.example/api/auth",
};

describe("parseFideAuthOptions", () => {
  it("accepts absolute URLs", () => {
    expect(parseFideAuthOptions(valid)).toEqual(valid);
  });

  it("keeps crossDomain only when set", () => {
    expect(parseFideAuthOptions({ ...valid, crossDomain: true })).toEqual({
      ...valid,
      crossDomain: true,
    });
    expect(parseFideAuthOptions({ ...valid, crossDomain: false })).toEqual(valid);
  });

  it("names a missing option", () => {
    expect(() => parseFideAuthOptions({ ...valid, convexUrl: "" })).toThrow(/set convexUrl/);
    expect(() =>
      parseFideAuthOptions({ convexUrl: valid.convexUrl } as unknown as typeof valid),
    ).toThrow(/set authBaseUrl/);
  });

  it("rejects relative and non-http URLs", () => {
    expect(() => parseFideAuthOptions({ ...valid, authBaseUrl: "/api/auth" })).toThrow(
      /authBaseUrl must be an absolute/,
    );
    expect(() => parseFideAuthOptions({ ...valid, convexUrl: "ws://example" })).toThrow(
      /convexUrl must be an absolute/,
    );
  });
});

describe("sameOriginSessionSignalClient", () => {
  it("notifies Better Auth's $sessionSignal when updateSession is called after ?ott exchange", () => {
    const notify = vi.fn();
    const plugin = sameOriginSessionSignalClient();
    const actions = plugin.getActions?.(vi.fn() as never, { notify } as never, undefined) as {
      updateSession: () => void;
    };
    actions.updateSession();
    expect(notify).toHaveBeenCalledWith("$sessionSignal");
  });
});

it("keeps a custom frontend session in one client and out of shared storage", async () => {
  const { createFideAuth } = await import("./createFideAuth");
  const storage = { getItem: vi.fn(), setItem: vi.fn() };
  const cookies: string[] = [];
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { location: { search: "" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    cookies.push(headers.get("better-auth-cookie") ?? "missing");
    return Response.json(
      {},
      {
        headers: String(url).endsWith("/frontend/poll")
          ? { "set-better-auth-cookie": "fide.session_token=example; Path=/; Secure" }
          : {},
      },
    );
  });
  try {
    const create = () => createFideAuth({ ...valid, crossDomain: "memory" }).authClient;
    const client = create();
    await client.$fetch("/frontend/poll", { method: "POST", body: {} });
    await client.$fetch("/get-session");
    await create().$fetch("/get-session");
    expect(cookies).toEqual(["", "fide.session_token=example", ""]);
    expect(storage.setItem).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
