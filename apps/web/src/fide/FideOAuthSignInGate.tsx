import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";

import { FideSharedCredentialWarning } from "./FideAccessModeChoice";
import { oauthSignInNotice } from "./providerEligibility";
import { useFideProviderEligibility } from "./useFideProviderEligibility";

/**
 * Renders subscription sign-in only where the environment allows it. On a shared environment the
 * children never mount, so a sign-in flow cannot start itself.
 */
export function FideOAuthSignInGate({
  environmentId,
  instanceId,
  title,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly title: string;
  readonly children: ReactNode;
}) {
  const notice = oauthSignInNotice(useFideProviderEligibility(environmentId), instanceId);
  if (notice === null) {
    return (
      <>
        <FideSharedCredentialWarning environmentId={environmentId} />
        {children}
      </>
    );
  }
  return <SettingsRow title={title} description={notice} />;
}
