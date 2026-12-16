import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { createBuildConfig, wslRuntimeArchiveStem } from "../build-desktop-artifact.ts";
import { cliArchiveStem } from "../build-cli-archive.ts";
import {
  applyFideDesktopBuild,
  fideBuildConfig,
  fideDesktopProductName,
  renderFideMacEntitlements,
} from "./desktopBuild.ts";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");

const fideConfig = (
  platform: "mac" | "linux" | "win",
  target: string,
  options: { readonly version?: string; readonly signed?: boolean } = {},
) =>
  Effect.gen(function* () {
    const version = options.version ?? "1.2.3";
    const signed = options.signed ?? false;
    const upstream = yield* createBuildConfig(
      platform,
      target,
      version,
      signed,
      false,
      undefined,
      undefined,
    );
    return fideBuildConfig(upstream, {
      version,
      signed,
      repoRoot: REPO_ROOT,
      entitlementsPath: "/tmp/entitlements.mac.plist",
    });
  });

it.layer(NodeServices.layer)("fide desktop build", (it) => {
  it.effect("ships the root MIT notice alongside the desktop app on every installer target", () =>
    Effect.gen(function* () {
      for (const [platform, target] of [
        ["mac", "dmg"],
        ["mac", "zip"],
        ["linux", "AppImage"],
        ["linux", "deb"],
        ["win", "nsis"],
      ] as const) {
        const config = yield* fideConfig(platform, target);
        assert.deepInclude(config.extraResources as unknown[], { from: "LICENSE", to: "LICENSE" });
      }
    }),
  );

  it.effect("names the app, artifacts and URL schemes Fide", () =>
    Effect.gen(function* () {
      const mac = yield* fideConfig("mac", "dmg");
      assert.nestedPropertyVal(mac, "appId", "work.fide.desktop");
      assert.nestedPropertyVal(mac, "productName", "Fide (Beta)");
      assert.nestedPropertyVal(mac, "artifactName", "Fide-${version}-${arch}.${ext}");
      assert.deepNestedPropertyVal(mac, "mac.protocols[0]", {
        name: "Fide",
        schemes: ["fide", "fide-dev"],
      });
      const extendInfo = (mac.mac as { readonly extendInfo: Record<string, unknown> }).extendInfo;
      assert.notInclude(JSON.stringify(extendInfo), "T3 Code");
      assert.include(String(extendInfo.NSCameraUsageDescription), "Fide lets commands");
      const nightly = yield* fideConfig("mac", "dmg", { version: "1.2.3-nightly.20260101.1" });
      assert.nestedPropertyVal(nightly, "productName", "Fide (Nightly)");
      assert.equal(fideDesktopProductName("T3 Code (Nightly)"), "Fide (Nightly)");
    }),
  );

  it.effect("packages the Linux launcher and AppStream metadata as fide-desktop", () =>
    Effect.gen(function* () {
      const linux = yield* fideConfig("linux", "deb", { version: "0.0.33" });
      assert.nestedPropertyVal(linux, "linux.executableName", "fide-desktop");
      const { fpm } = linux.deb as { readonly fpm: ReadonlyArray<string> };
      assert.isTrue(fpm.some((entry) => entry.endsWith("=/usr/share/doc/fide-desktop/copyright")));
      const metainfoDestination = "=/usr/share/metainfo/work.fide.desktop.metainfo.xml";
      const metainfo = fpm.find((entry) => entry.endsWith(metainfoDestination));
      if (metainfo === undefined) throw new Error("Missing packaged AppStream metadata");
      const fs = yield* FileSystem.FileSystem;
      const xml = yield* fs.readFileString(metainfo.slice(0, -metainfoDestination.length));
      assert.include(xml, '<launchable type="desktop-id">fide-desktop.desktop</launchable>');
      assert.include(xml, '<icon type="stock">fide-desktop</icon>');
      assert.include(xml, "<binary>fide-desktop</binary>");
      assert.include(
        linux.files as string[],
        "!apps/desktop/{resources,prod-resources}/linux/*.metainfo.xml",
      );
    }),
  );

  it.effect("names updatable AppImages Fide, apart per channel", () =>
    Effect.gen(function* () {
      const appImage = (version: string) =>
        Effect.gen(function* () {
          const upstream = yield* createBuildConfig(
            "linux",
            "AppImage",
            version,
            false,
            true,
            1234,
            undefined,
          );
          return fideBuildConfig(upstream, {
            version,
            signed: false,
            repoRoot: REPO_ROOT,
            entitlementsPath: "/tmp/entitlements.mac.plist",
          }).appImage;
        });
      assert.deepStrictEqual(yield* appImage("1.2.3"), { artifactName: "Fide-${arch}.${ext}" });
      assert.deepStrictEqual(yield* appImage("1.2.3-nightly.20260101.1"), {
        artifactName: "Fide-Nightly-${arch}.${ext}",
      });
    }),
  );

  it.effect("requires Developer ID signing for the Mac app and DMG without a passkey profile", () =>
    Effect.gen(function* () {
      const config = yield* fideConfig("mac", "dmg", { version: "0.0.33", signed: true });
      assert.nestedPropertyVal(config, "mac.forceCodeSigning", true);
      assert.nestedPropertyVal(config, "mac.entitlements", "/tmp/entitlements.mac.plist");
      assert.notNestedProperty(config, "mac.provisioningProfile");
      assert.nestedPropertyVal(config, "dmg.sign", true);

      const unsigned = yield* fideConfig("mac", "dmg", { version: "0.0.33" });
      assert.notNestedProperty(unsigned, "mac.forceCodeSigning");
      assert.notNestedProperty(unsigned, "mac.entitlements");
      assert.nestedPropertyVal(unsigned, "dmg.sign", false);
    }),
  );

  it("names the WSL runtime archive directory like the CLI archive", () => {
    assert.equal(wslRuntimeArchiveStem("1.2.3", "x64"), cliArchiveStem("1.2.3", "linux", "x64"));
  });

  it("renders Developer ID entitlements without the passkey group", () => {
    const entitlements = renderFideMacEntitlements();
    // A new key here means upstream added an entitlement; decide whether Fide's signing needs it.
    assert.deepStrictEqual(
      [...entitlements.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]),
      [
        "com.apple.security.cs.allow-jit",
        "com.apple.security.cs.allow-unsigned-executable-memory",
        "com.apple.security.cs.disable-library-validation",
        "com.apple.security.automation.apple-events",
        "com.apple.security.device.camera",
        "com.apple.security.device.audio-input",
      ],
    );
    assert.notInclude(entitlements, "com.apple.developer.associated-domains");
    assert.notInclude(entitlements, "com.apple.developer.web-browser.public-key-credential");
  });

  it.effect("stages the entitlements and license, and names the package fide-desktop", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stageAppDir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-desktop-build-" });
      const upstream = yield* createBuildConfig(
        "mac",
        "dmg",
        "1.2.3",
        true,
        false,
        undefined,
        undefined,
      );
      const pkg = yield* applyFideDesktopBuild({
        stagePackageJson: { name: "t3code", version: "1.2.3", build: upstream },
        signed: true,
        repoRoot: REPO_ROOT,
        stageAppDir,
      });
      assert.equal(pkg.name, "fide-desktop");
      assert.equal(pkg.productName, "Fide");
      assert.equal(
        yield* fs.readFileString(`${stageAppDir}/entitlements.mac.plist`),
        renderFideMacEntitlements(),
      );
      assert.isTrue(yield* fs.exists(`${stageAppDir}/LICENSE`));
    }).pipe(Effect.scoped),
  );
});
