declare const __FIDE_BUILD_CLOUD_ORIGIN__: string | undefined;

/**
 * Host of the Fide web app that the renderer signs in through, or undefined in builds without
 * Fide Cloud. Its auth backend checks the renderer's `fide://app` Origin against its trusted
 * origins, so the main window keeps that header on requests to this host.
 */
export const fideCloudHostname: string | undefined =
  typeof __FIDE_BUILD_CLOUD_ORIGIN__ === "undefined" || __FIDE_BUILD_CLOUD_ORIGIN__ === ""
    ? undefined
    : new URL(__FIDE_BUILD_CLOUD_ORIGIN__).hostname;
