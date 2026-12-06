import { createFileRoute, redirect } from "@tanstack/react-router";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { FideBoatOAuthCallbackSurface } from "../fide/FideBoatOAuthCallback";

export const Route = createFileRoute("/hosting/boat/callback")({
  beforeLoad: () => {
    if (!hasCloudPublicConfig()) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: FideBoatOAuthCallbackSurface,
});
