// Fide's identity, copy and signing for the desktop build. Upstream's build-desktop-artifact.ts
// produces T3 Code's electron-builder config; `applyFideDesktopBuild` turns it into Fide's.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { FIDE_DEV_SCHEME, FIDE_SCHEME } from "@t3tools/shared/fide/appScheme";
import { toFideUiText } from "@t3tools/shared/fide/uiText";

import {
  renderMacPasskeyEntitlements,
  resolveDesktopUpdateChannel,
} from "../build-desktop-artifact.ts";

const APP_ID = "work.fide.desktop";
const PACKAGE_NAME = "fide-desktop";
const PUBLISHER = "Fide Holdings, Inc.";
const PRODUCT_NAME = "Fide";
const METAINFO_FILE = `${APP_ID}.metainfo.xml`;

/**
 * Whether signed Mac builds carry T3's Clerk passkey entitlements. Fide signs with Developer ID
 * and has no provisioning profile for them, so upstream's passkey configuration stays off.
 */
export const FIDE_MAC_PASSKEY_SIGNING = false as boolean;

/** The product name users see, such as "Fide (Beta)", from upstream's "T3 Code (Beta)". */
export const fideDesktopProductName = toFideUiText;

type Section = Record<string, unknown>;

const section = (parent: Section, key: string): Section => {
  const value = parent[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `Upstream electron-builder config has no "${key}" object; update fide/desktopBuild.ts.`,
    );
  }
  return value as Section;
};

const list = (parent: Section, key: string): ReadonlyArray<unknown> => {
  const value = parent[key];
  if (!Array.isArray(value)) {
    throw new Error(
      `Upstream electron-builder config has no "${key}" list; update fide/desktopBuild.ts.`,
    );
  }
  return value;
};

/** Replaces upstream's "T3 Code" protocol entry and fails when upstream no longer has one. */
const withFideProtocol = (protocols: ReadonlyArray<unknown>): ReadonlyArray<unknown> => {
  const upstream = protocols.findIndex(
    (protocol) => (protocol as { readonly name?: unknown }).name === "T3 Code",
  );
  if (upstream === -1) {
    throw new Error(
      'Upstream electron-builder config has no "T3 Code" protocol; update fide/desktopBuild.ts.',
    );
  }
  return protocols.map((protocol, index) =>
    index === upstream ? { name: PRODUCT_NAME, schemes: [FIDE_SCHEME, FIDE_DEV_SCHEME] } : protocol,
  );
};

/** `object` with `entries` inserted before `key`, so the JSON reads like upstream's with additions. */
const withEntriesBefore = (object: Section, key: string, entries: Section): Section =>
  Object.fromEntries(
    Object.entries(object).flatMap(([name, value]) =>
      name === key ? [...Object.entries(entries), [name, value]] : [[name, value]],
    ),
  );

/**
 * Mac entitlements for Developer ID signing: upstream's, without its passkey group. Derived from
 * upstream's renderer so entitlements it adds reach Fide; `desktopBuild.test.ts` lists the keys
 * so a new one is reviewed.
 */
export function renderFideMacEntitlements(): string {
  const upstream = renderMacPasskeyEntitlements(
    { appId: APP_ID, teamId: "TEAMID0000", rpDomains: [], provisioningProfilePath: "" },
    { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
  );
  const withoutPasskeys = upstream.replace(
    /<dict>[\s\S]*?(?=\n {4}<key>com\.apple\.security\.)/,
    "<dict>",
  );
  if (
    /application-identifier|team-identifier|associated-domains|keychain-access-groups/.test(
      withoutPasskeys,
    )
  ) {
    throw new Error(
      "Could not remove the passkey entitlements from upstream's; update fide/desktopBuild.ts.",
    );
  }
  return withoutPasskeys;
}

/**
 * Fide's electron-builder config from upstream's. `entitlementsPath` is where the Mac entitlements
 * from `renderFideMacEntitlements` are written; upstream's own entitlements win when it sets any.
 */
export function fideBuildConfig(
  upstream: Section,
  input: {
    readonly version: string;
    readonly signed: boolean;
    readonly repoRoot: string;
    readonly entitlementsPath: string;
  },
): Section {
  const config: Section = {
    ...upstream,
    appId: APP_ID,
    artifactName: "Fide-${version}-${arch}.${ext}",
  };

  const files = list(upstream, "files");
  const gnomeExtension = files.indexOf("!apps/desktop/gnome-extension");
  if (gnomeExtension === -1) {
    throw new Error(
      'Upstream electron-builder config no longer excludes "apps/desktop/gnome-extension"; update fide/desktopBuild.ts.',
    );
  }
  config.files = [
    ...files.slice(0, gnomeExtension),
    "!apps/desktop/{resources,prod-resources}/linux/*.metainfo.xml",
    ...files.slice(gnomeExtension),
  ];
  // The root MIT notice ships beside the app; `applyFideDesktopBuild` stages it.
  config.extraResources = [{ from: "LICENSE", to: "LICENSE" }, ...list(upstream, "extraResources")];

  if (upstream.mac) {
    const mac = section(upstream, "mac");
    const extendInfo = Object.fromEntries(
      Object.entries(section(mac, "extendInfo")).map(([key, value]) => [
        key,
        typeof value === "string" ? toFideUiText(value) : value,
      ]),
    );
    const signedMac = input.signed
      ? withEntriesBefore({ ...mac, extendInfo }, "sign", { forceCodeSigning: true })
      : { ...mac, extendInfo };
    config.mac = {
      ...signedMac,
      protocols: withFideProtocol(list(mac, "protocols")),
      ...(input.signed && mac.entitlements === undefined
        ? { entitlements: input.entitlementsPath }
        : {}),
    };
  }

  if (upstream.dmg) {
    config.dmg = { sign: input.signed, ...section(upstream, "dmg") };
  }

  if (upstream.linux) {
    config.linux = {
      ...section(upstream, "linux"),
      executableName: PACKAGE_NAME,
      maintainer: `${PUBLISHER} <legal@fide.work>`,
      protocols: withFideProtocol(list(section(upstream, "linux"), "protocols")),
    };
    if (upstream.appImage) {
      config.appImage = {
        artifactName:
          resolveDesktopUpdateChannel(input.version) === "nightly"
            ? "Fide-Nightly-${arch}.${ext}"
            : "Fide-${arch}.${ext}",
      };
    }
    config.deb = {
      ...section(upstream, "deb"),
      // FPM runs outside the staged app directory, so source paths must be absolute.
      fpm: [
        `${input.repoRoot}/apps/desktop/resources/linux/${METAINFO_FILE}=/usr/share/metainfo/${METAINFO_FILE}`,
        `${input.repoRoot}/LICENSE=/usr/share/doc/${PACKAGE_NAME}/copyright`,
      ],
    };
  }

  return config;
}

/**
 * Stages what Fide's build needs beside upstream's and returns `stagePackageJson` with Fide's
 * package identity and electron-builder config.
 */
export const applyFideDesktopBuild = Effect.fn("applyFideDesktopBuild")(function* <
  P extends { readonly name: string; readonly version: string; readonly build: Section },
>(input: {
  readonly stagePackageJson: P;
  readonly signed: boolean;
  readonly repoRoot: string;
  readonly stageAppDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { name: _upstreamName, ...rest } = input.stagePackageJson;
  const entitlementsPath = path.join(input.stageAppDir, "entitlements.mac.plist");
  const build = fideBuildConfig(input.stagePackageJson.build, {
    version: input.stagePackageJson.version,
    signed: input.signed,
    repoRoot: input.repoRoot,
    entitlementsPath,
  });

  if (build.mac && input.signed && section(build, "mac").entitlements === entitlementsPath) {
    yield* fs.writeFileString(entitlementsPath, renderFideMacEntitlements());
  }
  yield* fs.copyFile(path.join(input.repoRoot, "LICENSE"), path.join(input.stageAppDir, "LICENSE"));

  return {
    name: PACKAGE_NAME,
    // Electron freezes `<appName> Safe Storage` from package.json before async app.setName() runs;
    // build.productName still controls the .app bundle name ("Fide (Beta)", etc.).
    productName: PRODUCT_NAME,
    ...rest,
    description:
      "Fide is a desktop app for coding agents. Work with your existing agent subscriptions, review code changes, and run commands in your projects. Connect from desktop, web, or mobile to continue working remotely.",
    homepage: "https://fide.work",
    author: PUBLISHER,
    build,
  };
});
