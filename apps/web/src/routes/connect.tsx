import { createFileRoute, redirect } from "@tanstack/react-router";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { FideConnectCliSurface } from "../fide/FideConnectCli";

export const Route = createFileRoute("/connect")({
  beforeLoad: () => {
    if (!hasCloudPublicConfig()) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: FideConnectCliSurface,
});
