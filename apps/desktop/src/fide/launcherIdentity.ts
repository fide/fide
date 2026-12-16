// Fide's identity for the dev/start launcher bundle that apps/desktop/scripts/electron-launcher.mjs
// patches into Electron.app on macOS. Plain Node runs it, so it imports no app code.
import { fideDesktopScheme } from "@t3tools/shared/fide/appScheme";
import { toFideUiText } from "@t3tools/shared/fide/uiText";

export function fideLauncherIdentity(input: {
  readonly isDevelopment: boolean;
  readonly devBundleIdSuffix: string;
}) {
  return {
    APP_DISPLAY_NAME: input.isDevelopment ? "Fide (Dev)" : "Fide (Beta)",
    APP_BUNDLE_ID: input.isDevelopment
      ? `work.fide.desktop.dev.${input.devBundleIdSuffix || "local"}`
      : "work.fide.desktop",
    APP_PROTOCOL_SCHEMES: [fideDesktopScheme(input.isDevelopment)],
  };
}

/** Upstream's Info.plist strings with the permission prompts' product name replaced. */
export function fideInfoPlistStrings(
  strings: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(strings).map(([key, value]) => [
      key,
      key.endsWith("UsageDescription") ? toFideUiText(value) : value,
    ]),
  );
}
