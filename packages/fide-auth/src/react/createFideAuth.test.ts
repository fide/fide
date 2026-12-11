import { describe, expect, it } from "vite-plus/test";

import { parseFideAuthOptions } from "./createFideAuth";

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
