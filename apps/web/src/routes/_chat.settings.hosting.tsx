import { createFileRoute } from "@tanstack/react-router";

import { FideHostingSettingsPage } from "../fide/FideWorkspaceSettingsPages";

export const Route = createFileRoute("/_chat/settings/hosting")({
  component: FideHostingSettingsPage,
});
