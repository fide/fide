import { createFileRoute } from "@tanstack/react-router";

import { FideWorkspaceSettingsPage } from "../fide/FideWorkspaceSettingsPages";

export const Route = createFileRoute("/_chat/settings/workspace")({
  component: FideWorkspaceSettingsPage,
});
