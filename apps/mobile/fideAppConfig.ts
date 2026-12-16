import type { ExpoConfig } from "expo/config";

import { clerkFrontendApiHostnameFromPublishableKey } from "../../packages/shared/src/relayAuth.ts";
import { loadRepoEnv } from "../../scripts/lib/public-config.ts";
import {
  MOBILE_APP_IDENTITY,
  MOBILE_HOSTED_HOST,
  MOBILE_THREAD_LINK_PATH,
  mobileAppleTeamId,
} from "./appIdentity.ts";

// Exact upstream strings that Fide rewrites anywhere in the config.
const FIDE_COPY: ReadonlyMap<string, string> = new Map([
  [
    "Subscription quotas from your connected T3 Code environments.",
    "Subscription quotas from your connected environments.",
  ],
  [
    "Shows the current state of active T3 Code agents.",
    "Shows the current state of active agents.",
  ],
  [
    "Allow T3 Code to connect to T3 Code servers on your local network or tailnet.",
    "Allow Fide to connect to coding environments on your local network or tailnet.",
  ],
  [
    "Allow T3 Code to save images and videos to your photo library.",
    "Allow Fide to save images and videos to your photo library.",
  ],
  [
    "Allow T3 Code to use your microphone for voice input.",
    "Allow Fide to use your microphone for voice input.",
  ],
  [
    "Allow T3 Code to use your camera to scan pairing QR codes and take photos to attach.",
    "Allow Fide to use your camera to scan pairing QR codes and take photos to attach.",
  ],
]);

// Production uses the release Android artwork; upstream's release assets reuse the development ones.
const FIDE_PRODUCTION_ASSETS: ReadonlyMap<string, string> = new Map([
  ["./assets/android-icon-foreground.png", "./assets/android-icon-foreground-prod.png"],
  ["./assets/android-icon-mark.png", "./assets/android-icon-foreground-prod.png"],
  ["./assets/android-notification-icon.png", "./assets/android-notification-icon-prod.png"],
]);

const UPSTREAM_RESIDUE = /T3 Code|t3tools|t3\.codes/;

function mapStrings(value: unknown, rewrite: (text: string) => string): unknown {
  if (typeof value === "string") return rewrite(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, rewrite));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapStrings(item, rewrite)]),
    );
  }
  return value;
}

function assertNoUpstreamText(value: unknown, path: string): void {
  if (typeof value === "string") {
    if (UPSTREAM_RESIDUE.test(value)) {
      throw new Error(`Upstream T3 Code text remains in app config at ${path}: ${value}`);
    }
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) assertNoUpstreamText(item, `${path}.${key}`);
  }
}

/** Applies Fide's identity, links, EAS settings, assets and copy to upstream's app config. */
export function withFideAppConfig(upstream: ExpoConfig): ExpoConfig {
  const repoEnv = loadRepoEnv();
  const extra = upstream.extra as {
    appVariant: keyof typeof MOBILE_APP_IDENTITY;
    iosPersonalTeamBuild: boolean;
  };
  const variant = extra.appVariant;
  const isIosPersonalTeamBuild = extra.iosPersonalTeamBuild;
  const identity = MOBILE_APP_IDENTITY[variant];
  const upstreamBundleIdentifier = upstream.ios?.bundleIdentifier;
  if (!upstreamBundleIdentifier)
    throw new Error("Upstream app config has no iOS bundle identifier.");
  const iosBundleIdentifier = isIosPersonalTeamBuild ? upstreamBundleIdentifier : identity.id;

  const appleTeamId = mobileAppleTeamId(repoEnv.FIDE_MOBILE_IOS_TEAM_ID);
  const easProjectId = repoEnv.FIDE_MOBILE_EAS_PROJECT_ID?.trim();
  const easOwner = repoEnv.FIDE_MOBILE_EAS_OWNER?.trim();
  const receivesHostedLinks = variant === "production";
  const clerkPublishableKey = repoEnv.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const clerkHost = clerkPublishableKey
    ? clerkFrontendApiHostnameFromPublishableKey(clerkPublishableKey)
    : undefined;
  const associatedDomains = [
    ...(receivesHostedLinks ? [`applinks:${MOBILE_HOSTED_HOST}`] : []),
    ...(clerkHost ? [`applinks:${clerkHost}`, `webcredentials:${clerkHost}`] : []),
  ];

  const usedAssets = new Set<string>();
  const rewrite = (text: string) => {
    const copy = FIDE_COPY.get(text);
    if (copy !== undefined) return copy;
    const asset = variant === "production" ? FIDE_PRODUCTION_ASSETS.get(text) : undefined;
    if (asset !== undefined) {
      usedAssets.add(text);
      return asset;
    }
    // Widget and share extension identifiers derive from the bundle identifier.
    return isIosPersonalTeamBuild ? text : text.replaceAll(upstreamBundleIdentifier, identity.id);
  };
  const {
    ios,
    android,
    updates,
    extra: upstreamExtra,
    owner: _owner,
    ...rest
  } = mapStrings(upstream, rewrite) as ExpoConfig;
  if (variant === "production") {
    for (const asset of FIDE_PRODUCTION_ASSETS.keys()) {
      if (!usedAssets.has(asset)) throw new Error(`Upstream app config no longer uses ${asset}.`);
    }
  }

  const { appleTeamId: _appleTeamId, associatedDomains: _associatedDomains, ...restIos } = ios!;
  const { eas, ...restExtra } = upstreamExtra!;
  const config: ExpoConfig = {
    ...rest,
    name: identity.name,
    slug: "fide",
    scheme: identity.scheme,
    updates: {
      ...updates,
      enabled: Boolean(easProjectId) && updates?.enabled === true,
      ...(easProjectId ? { url: `https://u.expo.dev/${easProjectId}` } : { url: undefined }),
    },
    ios: {
      ...restIos,
      bundleIdentifier: iosBundleIdentifier,
      ...(appleTeamId && !isIosPersonalTeamBuild ? { appleTeamId } : {}),
      ...(associatedDomains.length > 0 && !isIosPersonalTeamBuild ? { associatedDomains } : {}),
      entitlements: {
        ...restIos.entitlements,
        "keychain-access-groups": [`$(AppIdentifierPrefix)${iosBundleIdentifier}`],
      },
    },
    android: {
      ...android,
      package: identity.id,
      intentFilters: receivesHostedLinks
        ? [
            {
              action: "VIEW",
              autoVerify: true,
              data: [
                { scheme: "https", host: MOBILE_HOSTED_HOST, pathPrefix: MOBILE_THREAD_LINK_PATH },
              ],
              category: ["BROWSABLE", "DEFAULT"],
            },
          ]
        : [],
    },
    extra: {
      ...restExtra,
      eas: { ...(easProjectId ? { projectId: easProjectId } : {}), observe: eas?.observe },
    },
    ...(easOwner ? { owner: easOwner } : {}),
  };
  assertNoUpstreamText(config, "config");
  return config;
}
