import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// The Fide backend URL is read when the config module loads, so each case loads it afresh.
async function loadPublicConfig(env: { convexUrl: string; relayUrl: string }) {
  vi.resetModules();
  vi.stubEnv("VITE_CONVEX_URL", env.convexUrl);
  vi.stubEnv("VITE_T3CODE_RELAY_URL", env.relayUrl);
  return await import("../cloud/publicConfig");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Connect configuration with Fide sign-in", () => {
  it("is available with the Fide backend and a secure relay URL, without Clerk settings", async () => {
    const config = await loadPublicConfig({
      convexUrl: "https://fide.example.convex.cloud",
      relayUrl: "https://relay.fide.example",
    });

    expect(config.hasCloudPublicConfig()).toBe(true);
    expect(config.resolveRelayClerkTokenOptions()).toEqual({
      template: "fide-relay",
      skipCache: true,
    });
  });

  it.each([
    ["no relay URL", "https://fide.example.convex.cloud", ""],
    ["an insecure relay URL", "https://fide.example.convex.cloud", "http://relay.fide.example"],
    ["no Fide backend", "", "https://relay.fide.example"],
  ])("is unavailable with %s", async (_label, convexUrl, relayUrl) => {
    const config = await loadPublicConfig({ convexUrl, relayUrl });

    expect(config.hasCloudPublicConfig()).toBe(false);
  });
});
