import { createFileRoute } from "@tanstack/react-router";

import { FideMembersSettingsPage } from "../fide/FideWorkspaceSettingsPages";

export const Route = createFileRoute("/_chat/settings/members")({
  component: FideMembersSettingsPage,
});
