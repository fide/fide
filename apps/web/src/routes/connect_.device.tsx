import { createFileRoute, redirect } from "@tanstack/react-router";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { FideConnectDeviceSurface } from "../fide/FideConnectDevice";

// `connect_` keeps this route out of /connect's layout, which has no outlet.
export const Route = createFileRoute("/connect_/device")({
  beforeLoad: () => {
    if (!hasCloudPublicConfig()) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: FideConnectDeviceSurface,
});
