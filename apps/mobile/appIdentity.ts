export const MOBILE_HOSTED_ORIGIN = "https://fide.work";
export const MOBILE_HOSTED_HOST = new URL(MOBILE_HOSTED_ORIGIN).hostname;
export const MOBILE_THREAD_LINK_PATH = "/threads/";

export const MOBILE_APP_IDENTITY = {
  development: { name: "Fide Dev", id: "work.fide.mobile.dev", scheme: "fide-dev" },
  preview: { name: "Fide Preview", id: "work.fide.mobile.preview", scheme: "fide-preview" },
  production: { name: "Fide", id: "work.fide.mobile", scheme: "fide" },
} as const;

export function mobileAppleTeamId(value: string | undefined): string | undefined {
  const teamId = value?.trim();
  if (teamId && !/^[A-Z0-9]{10}$/.test(teamId)) {
    throw new Error("FIDE_MOBILE_IOS_TEAM_ID must be a 10-character Apple Team ID.");
  }
  return teamId || undefined;
}

export function mobileAppLinks(env: Readonly<Record<string, string | undefined>>) {
  const { id } = MOBILE_APP_IDENTITY.production;
  const teamId = mobileAppleTeamId(env.FIDE_MOBILE_IOS_TEAM_ID);
  const fingerprint = env.FIDE_MOBILE_ANDROID_CERT_SHA256?.trim().toUpperCase();
  if (fingerprint && !/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/.test(fingerprint)) {
    throw new Error(
      "FIDE_MOBILE_ANDROID_CERT_SHA256 must be a colon-separated SHA-256 fingerprint.",
    );
  }
  return {
    "apple-app-site-association.json": {
      applinks: {
        details: teamId
          ? [{ appIDs: [`${teamId}.${id}`], components: [{ "/": `${MOBILE_THREAD_LINK_PATH}*` }] }]
          : [],
      },
    },
    "assetlinks.json": fingerprint
      ? [
          {
            relation: ["delegate_permission/common.handle_all_urls"],
            target: {
              namespace: "android_app",
              package_name: id,
              sha256_cert_fingerprints: [fingerprint],
            },
          },
        ]
      : [],
  };
}
