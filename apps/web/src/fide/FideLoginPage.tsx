import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { FideConnectAccountGate, FideConnectPage } from "./FideConnectPage";
import { fideCloudAuth } from "./FideCloudProvider";
import { switchToWorkspace, useFideActiveWorkspace } from "./useFideActiveWorkspace";

/** Standalone sign-in entry point reached from marketing links (`/login`). */
export function FideLoginPage() {
  if (!fideCloudAuth) {
    return (
      <FideConnectPage
        title="Fide sign-in unavailable"
        description="This copy of Fide is not connected to Fide Cloud."
      />
    );
  }
  return (
    <FideConnectPage title="Sign in to Fide" description="Sign in to open your workspace.">
      <FideConnectAccountGate>{() => <LoginWorkspaceRedirect />}</FideConnectAccountGate>
    </FideConnectPage>
  );
}

function LoginWorkspaceRedirect() {
  const router = useRouter();
  const { workspaces, workspace } = useFideActiveWorkspace();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves /login once sign-in succeeds and the account's workspace list loads
  useEffect(() => {
    if (workspaces === undefined) return;
    if (workspace !== null) {
      switchToWorkspace(router, workspace, { keepSettingsPath: false, replace: true });
    } else {
      router.history.replace("/");
    }
  }, [router, workspace, workspaces]);

  return <p className="text-sm text-muted-foreground">Opening workspace…</p>;
}
