import { createFideAuth, FideAuthProvider, type FideInviteOptions } from "@fide-work/auth/react";
import { createContext, lazy, type ReactNode, Suspense, use } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { isGuestPage } from "~/guestPage";
import type { AppRouter } from "~/router";
import { FideCloudConnectionScope } from "./FideCloudConnectionScope";
import { FideLabsSync } from "./FideLabsSync";
import { FideWorkspaceConnectionSync } from "./FideWorkspaceConnectionSync";
import { FideSuggestionsWatcher } from "./suggestions/FideSuggestionsWatcher";
import { FIDE_CLOUD_AUTH_PATH, fideCloudConvexUrl, fideCloudOrigin } from "./cloudConfig";
import { FideSignInPage } from "./FideSignIn";
import { FideWorkspaceIconPicker } from "./FideWorkspaceIconPicker";
import { FideCloudSessionTracker } from "./fideCloudSessionState";
import { leaveCurrentWorkspace, switchToWorkspace } from "./useFideActiveWorkspace";

// Loaded on demand so local-only starts skip the relay client.
const FideRelayAccountBridge = lazy(() => import("./FideRelayAccountBridge"));

/** Fide sign-in clients for Fide Cloud; null when Fide Cloud is not configured. */
export const fideCloudAuth = fideCloudConvexUrl
  ? createFideAuth({
      convexUrl: fideCloudConvexUrl,
      authBaseUrl: `${fideCloudOrigin()}${FIDE_CLOUD_AUTH_PATH}`,
      crossDomain: isElectron,
    })
  : null;

const CREATE_WORKSPACE_NOTE = "This disconnects the current workspace's cloud sandboxes.";

const FideRouterContext = createContext<AppRouter | null>(null);

/** Router passed to `FideCloudProvider`, available above `<RouterProvider>`. */
export function useFideRouter(): AppRouter | null {
  return use(FideRouterContext);
}

export function FideCloudProvider({
  router,
  children,
}: {
  readonly router: AppRouter;
  readonly children: ReactNode;
}) {
  const invites: FideInviteOptions = {
    origin: fideCloudOrigin(),
    onAccepted: (workspace) => {
      switchToWorkspace(router, workspace, { keepSettingsPath: false, replace: true });
      toastManager.add({ type: "success", title: "Joined workspace" });
    },
    onError: (message) =>
      toastManager.add({ type: "error", title: "Could not accept invite", description: message }),
    verificationShell: FideSignInPage,
  };
  if (!fideCloudAuth) {
    return <FideRouterContext value={router}>{children}</FideRouterContext>;
  }
  return (
    <FideRouterContext value={router}>
      <FideAuthProvider
        auth={fideCloudAuth}
        invites={invites}
        workspaceIconPicker={FideWorkspaceIconPicker}
        createWorkspaceNote={CREATE_WORKSPACE_NOTE}
        onWorkspaceChange={(workspace) =>
          switchToWorkspace(router, workspace, { keepSettingsPath: true, replace: true })
        }
        onWorkspaceLeave={(workspaceId) => leaveCurrentWorkspace(router, workspaceId)}
      >
        <FideCloudSessionTracker />
        {!isGuestPage() ? (
          <>
            <FideWorkspaceConnectionSync />
            <FideCloudConnectionScope />
            <FideLabsSync />
            <FideSuggestionsWatcher />
          </>
        ) : null}
        {!isGuestPage() && hasCloudPublicConfig() ? (
          <Suspense fallback={null}>
            <FideRelayAccountBridge />
          </Suspense>
        ) : null}
        {children}
      </FideAuthProvider>
    </FideRouterContext>
  );
}
