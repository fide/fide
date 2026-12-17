import { desktopSocialHandler } from "./desktopOAuth";
import { createFideAuth, desktopSocial } from "@fide-work/auth/react";
import { isElectron } from "~/env";
import {
  FIDE_CLOUD_AUTH_PATH,
  fideCloudConvexUrl,
  fideCloudOrigin,
  isT3Desktop,
} from "./cloudConfig";
/** Fide sign-in clients for Fide Cloud; null when Fide Cloud is not configured. */
export const fideCloudAuth = fideCloudConvexUrl
  ? createFideAuth({
      convexUrl: fideCloudConvexUrl,
      authBaseUrl: `${fideCloudOrigin()}${FIDE_CLOUD_AUTH_PATH}${isT3Desktop ? "/t3" : ""}`,
      crossDomain: isT3Desktop ? "memory" : isElectron,
    })
  : null;
if (isElectron && !isT3Desktop && fideCloudAuth)
  desktopSocial.set(fideCloudAuth.authClient, desktopSocialHandler(fideCloudAuth));
