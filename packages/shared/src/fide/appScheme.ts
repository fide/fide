/**
 * URL schemes of Fide's apps: the desktop renderer's origin (`fide://app`) and the links the OS
 * opens in Fide, such as `fide://pair`. Fide mobile registers the same names
 * (`apps/mobile/appIdentity.ts`). Development builds use their own scheme so they never take a
 * packaged app's links. `appSchemeCoverage.test.ts` keeps upstream's `t3code` scheme out.
 */
export const FIDE_SCHEME = "fide";
export const FIDE_DEV_SCHEME = "fide-dev";

/** A Fide app link protocol: `fide:` or a channel variant such as `fide-dev:` or `fide-preview:`. */
export const FIDE_LINK_PROTOCOL = /^fide(?:-[a-z]+)?:$/;

export function fideDesktopScheme(development: boolean): string {
  return development ? FIDE_DEV_SCHEME : FIDE_SCHEME;
}
