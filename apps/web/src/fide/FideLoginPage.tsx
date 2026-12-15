import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { FideConnectPage, FideLoginGate } from "./FideConnectPage";
import { fideCloudAuth } from "./FideCloudProvider";
import { switchToWorkspace, useFideActiveWorkspace } from "./useFideActiveWorkspace";

/** Standalone sign-in entry point reached from marketing links (`/login`). */
export function FideLoginPage() {
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warm the router cache while /login is visible without mounting the draft screen
  useEffect(() => {
    if (fideCloudAuth) void router.preloadRoute({ to: "/" });
  }, [router]);

  if (!fideCloudAuth) {
    return (
      <FideConnectPage
        title="Fide sign-in unavailable"
        description="This copy of Fide is not connected to Fide Cloud."
      />
    );
  }
  return (
    <FideLoginGate onSkip={() => router.navigate({ to: "/", replace: true })}>
      <LoginWorkspaceRedirect />
    </FideLoginGate>
  );
}

const ALLOWED_RETURN_ORIGINS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "https://fide.work": ["https://fide.work", "https://gateway.fide.work"],
  "https://dev.fide.work": ["https://dev.fide.work", "https://gateway-dev.fide.work"],
};

function safeReturnToUrl(): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("returnTo");
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const allowed = ALLOWED_RETURN_ORIGINS[window.location.origin] ?? [window.location.origin];
    return parsed.protocol === "https:" && allowed.includes(parsed.origin) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function LoginWorkspaceRedirect() {
  const router = useRouter();
  const { workspaces, workspace } = useFideActiveWorkspace();
  const returnTo = safeReturnToUrl();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves /login once sign-in succeeds and redirects back to Gateway or the active workspace
  useEffect(() => {
    if (returnTo !== null) {
      window.location.replace(returnTo);
      return;
    }
    if (workspaces === undefined) return;
    if (workspace !== null) {
      switchToWorkspace(router, workspace, { keepSettingsPath: false, replace: true });
    } else {
      router.history.replace("/");
    }
  }, [returnTo, router, workspace, workspaces]);

  return (
    <p className="text-sm text-muted-foreground">
      {returnTo !== null ? "Returning to Fide Gateway…" : "Opening workspace…"}
    </p>
  );
}
