import { createFileRoute } from "@tanstack/react-router";
import { ExtensionDeviceApprovalPage } from "../extensions/host";

export const Route = createFileRoute("/connect_/device")({
  component: ExtensionDeviceApprovalPage,
});
