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
    const actions = plugin.getActions?.(
      vi.fn() as never,
      { notify } as never,
      undefined,
    ) as { updateSession: () => void };
    actions.updateSession();
    expect(notify).toHaveBeenCalledWith("$sessionSignal");
  });
});
