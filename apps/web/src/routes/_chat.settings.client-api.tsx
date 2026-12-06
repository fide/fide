import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { FideClientSettings } from "../fide/client/FideClientSettings";

function ClientApiSettingsPanel() {
  return (
    <SettingsPageContainer>
      <FideClientSettings />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/client-api")({
  component: ClientApiSettingsPanel,
});
