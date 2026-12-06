import { afterEach, expect, it, vi } from "vite-plus/test";

import { mobileAppLinks } from "./appIdentity.ts";

const testEnv = vi.hoisted(() => ({ value: {} as Record<string, string | undefined> }));
vi.mock("../../scripts/lib/public-config.ts", () => ({ loadRepoEnv: () => testEnv.value }));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined, env: Record<string, string> = {}) {
  vi.resetModules();
  testEnv.value = variant === undefined ? env : { ...env, APP_VARIANT: variant };
  for (const [name, value] of Object.entries(testEnv.value)) vi.stubEnv(name, value);
  vi.stubEnv("EXPO_NO_TYPESCRIPT_SETUP", "1");
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "Fide", "work.fide.mobile", "fide"],
  ["development", "Fide Dev", "work.fide.mobile.dev", "fide-dev"],
  ["preview", "Fide Preview", "work.fide.mobile.preview", "fide-preview"],
  ["production", "Fide", "work.fide.mobile", "fide"],
])("uses Fide's app identity for APP_VARIANT=%j", async (variant, name, id, scheme) => {
  const config = await loadConfig(variant);
  expect(config.name).toBe(name);
  expect(config.scheme).toBe(scheme);
  expect(config.ios?.bundleIdentifier).toBe(id);
  expect(config.android?.package).toBe(id);
  expect(config.ios?.appleTeamId).toBeUndefined();
  expect(config.updates).toMatchObject({ enabled: false });
  expect(config.updates?.url).toBeUndefined();
  if (variant === "development" || variant === "preview") {
    expect(config.ios?.associatedDomains).toBeUndefined();
    expect(config.android?.intentFilters).toEqual([]);
  }
});

it("associates production Fide thread links with the configured signing identities", async () => {
  const env = {
    FIDE_MOBILE_IOS_TEAM_ID: "EXAMPLE123",
    FIDE_MOBILE_ANDROID_CERT_SHA256: Array.from({ length: 32 }, () => "AB").join(":"),
    FIDE_MOBILE_EAS_PROJECT_ID: "12345678-1234-4123-8123-0123456789ab",
    FIDE_MOBILE_EAS_OWNER: "example",
  };
  const config = await loadConfig("production", env);
  expect(config.ios?.associatedDomains).toEqual(["applinks:fide.work"]);
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host: "fide.work", pathPrefix: "/threads/" },
  ]);
  expect(config.owner).toBe(env.FIDE_MOBILE_EAS_OWNER);
  expect(config.updates).toMatchObject({
    enabled: true,
    url: `https://u.expo.dev/${env.FIDE_MOBILE_EAS_PROJECT_ID}`,
  });
  const links = mobileAppLinks(env);
  expect(links["apple-app-site-association.json"].applinks.details).toEqual([
    {
      appIDs: [`${config.ios?.appleTeamId}.${config.ios?.bundleIdentifier}`],
      components: [{ "/": "/threads/*" }],
    },
  ]);
  expect(links["assetlinks.json"][0]?.target).toMatchObject({
    package_name: config.android?.package,
    sha256_cert_fingerprints: [env.FIDE_MOBILE_ANDROID_CERT_SHA256],
  });
});

it("publishes no app associations when signing identities are absent", () => {
  expect(mobileAppLinks({})).toEqual({
    "apple-app-site-association.json": { applinks: { details: [] } },
    "assetlinks.json": [],
  });
  expect(() => mobileAppLinks({ FIDE_MOBILE_IOS_TEAM_ID: "invalid" })).toThrow(
    "FIDE_MOBILE_IOS_TEAM_ID",
  );
  expect(() => mobileAppLinks({ FIDE_MOBILE_ANDROID_CERT_SHA256: "invalid" })).toThrow(
    "FIDE_MOBILE_ANDROID_CERT_SHA256",
  );
});

it("uses the configured Clerk host for account links", async () => {
  const config = await loadConfig("development", {
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("clerk.example.com$")}`,
  });
  expect(config.ios?.associatedDomains).toEqual([
    "applinks:clerk.example.com",
    "webcredentials:clerk.example.com",
  ]);
});
