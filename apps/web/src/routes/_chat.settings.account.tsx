import { createFileRoute } from "@tanstack/react-router";

import { FideAccountSettingsPage } from "../fide/FideWorkspaceSettingsPages";

export const Route = createFileRoute("/_chat/settings/account")({
  component: FideAccountSettingsPage,
});
