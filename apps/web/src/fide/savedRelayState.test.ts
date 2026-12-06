import { describe, expect, it } from "vite-plus/test";

import { savedRelayState } from "./savedRelayState";

const badge = (input: Partial<Parameters<typeof savedRelayState>[0]>) =>
  savedRelayState({
    hidden: false,
    registration: "registered",
    availability: "online",
    discoveryFailed: false,
    ...input,
  }).badge;

describe("savedRelayState", () => {
  it("names a hidden environment Hidden whatever the relay says", () => {
    expect(badge({ hidden: true, registration: "unregistered", availability: "error" })).toBe(
      "Hidden",
    );
  });

  it("names one the loaded relay list lacks Missing", () => {
    expect(badge({ registration: "unregistered", availability: undefined })).toBe("Missing");
  });

  it("names a registered but offline environment Offline", () => {
    expect(badge({ availability: "offline" })).toBe("Offline");
  });

  it("names it Unknown when its status check failed", () => {
    expect(badge({ availability: "error" })).toBe("Unknown");
  });

  it("names it Unknown when the relay list could not be loaded", () => {
    expect(
      badge({ registration: "unknown", availability: undefined, discoveryFailed: true }),
    ).toBe("Unknown");
  });

  it("names it Not added while the relay list is still loading", () => {
    expect(badge({ registration: "unknown", availability: undefined })).toBe("Not added");
  });

  it("names a registered, reachable one Not added", () => {
    expect(badge({ availability: "online" })).toBe("Not added");
    expect(badge({ availability: "checking" })).toBe("Not added");
  });
});
