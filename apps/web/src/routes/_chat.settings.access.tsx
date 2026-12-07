import { createFileRoute } from "@tanstack/react-router";
import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";
import { validateClientProjectSearch } from "../fide/client/clientSettings.logic";

function SettingsAccessRoute() {
  return <ConnectionsSettings view="access" />;
}

export const Route = createFileRoute("/_chat/settings/access")({
  validateSearch: validateClientProjectSearch,
  component: SettingsAccessRoute,
});
