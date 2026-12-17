import type { ClerkProviderProps } from "@clerk/electron/react";

// Clerk's default post-sign-out navigation reloads the renderer, discarding
// the independent Fide session. Let Clerk finish signing out in place.
const afterSignOutUrl = "/fide/t3-signed-out";

const navigate: NonNullable<ClerkProviderProps["routerPush"]> = (to, options) => {
  if (to !== afterSignOutUrl) options?.windowNavigate(to);
};

export const desktopClerkNavigation = {
  afterSignOutUrl,
  afterMultiSessionSingleSignOutUrl: afterSignOutUrl,
  routerPush: navigate,
  routerReplace: navigate,
};
