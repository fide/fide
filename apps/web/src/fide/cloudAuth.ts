import { desktopSocialHandler } from "./desktopOAuth";
import { createFideAuth, desktopSocial } from "@fide-work/auth/react";
import { isElectron } from "~/env";
import { FIDE_CLOUD_AUTH_PATH, fideCloudConvexUrl, fideCloudOrigin } from "./cloudConfig";
/** Fide sign-in clients for Fide Cloud; null when Fide Cloud is not configured. */
export const fideCloudAuth = fideCloudConvexUrl
  ? createFideAuth({
      convexUrl: fideCloudConvexUrl,
      authBaseUrl: `${fideCloudOrigin()}${FIDE_CLOUD_AUTH_PATH}`,
      crossDomain: isElectron,
    })
  : null;
if (isElectron && fideCloudAuth)
  desktopSocial.set(fideCloudAuth.authClient, desktopSocialHandler(fideCloudAuth));
