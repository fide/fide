import type { ManagementEntry } from "./accountPage";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, LayersIcon, LogInIcon, LogOutIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { useCloudLinkState } from "~/cloud/cloudLinkState";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";

import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { useFideCloud } from "./FideCloudProvider";
import { useFideDesktopSignIn } from "./useFideDesktopSignIn";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import {
  FideLogo,
  FideManagementDialog,
  WorkspaceMenuItems,
  AddWorkspaceMenu,
} from "./FideManagementDialog";

const POPUP_CLASS = "w-60 [--popover:var(--background)]";

export function FideWorkspaceSelector({ onBackdrop }: { readonly onBackdrop: boolean }) {
  const { configured } = useFideCloud();
  if (!configured) return null;
  return <WorkspaceSelectorInner onBackdrop={onBackdrop} />;
}

function WorkspaceSelectorInner({ onBackdrop }: { readonly onBackdrop: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const {
    convexConfigured,
    session,
    isAuthenticated,
    workspaces,
    workspace: activeWorkspace,
    selectWorkspace,
  } = useFideCloud();
  const signIn = useFideDesktopSignIn();

  const t3RelaySession = useAtomValue(managedRelaySessionAtom);
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const t3CloudLink = useCloudLinkState(primaryEnvironmentId);
  const showT3Connect = isElectron && hasCloudPublicConfig();
  const t3Status = t3CloudLink.data?.linked
    ? gt`Linked`
    : t3RelaySession !== null
      ? gt`Signed in`
      : gt`Off`;

  const [managing, setManaging] = useState<ManagementEntry | null>(null);

  const triggerLabel = activeWorkspace?.name ?? gt`Workspaces`;

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={gt`Workspaces`}
              variant={onBackdrop ? "media-navigation" : "ghost"}
              size="sm"
              className={cn(
                "relative z-10 inline-flex max-w-44 min-w-0 shrink items-center [-webkit-app-region:no-drag] md:ml-[var(--workspace-titlebar-content-left)]",
                onBackdrop && "top-auto translate-y-0",
              )}
            />
          }
        >
          {activeWorkspace ? (
            <WorkspaceAvatar
              seed={activeWorkspace.publicId}
              icon={activeWorkspace.icon}
              className="size-4 shrink-0"
            />
          ) : (
            <LayersIcon className="size-3.5 shrink-0 opacity-80" />
          )}
          <span className="truncate text-sm tracking-tight">{triggerLabel}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
        </MenuTrigger>
        <MenuPopup align="start" side="bottom" className={POPUP_CLASS}>
          <MenuGroup>
            <div className="flex items-center justify-between pe-1">
              <MenuGroupLabel>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex items-center text-base text-foreground">
                    <FideLogo />
                  </span>
                  {!session.user ? (
                    <span className="font-normal text-muted-foreground">
                      <T>Shared workspaces</T>
                    </span>
                  ) : null}
                </span>
              </MenuGroupLabel>
              {session.user ? (
                <MenuPrimitive.Item
                  nativeButton
                  render={<Button variant="ghost-muted" size="icon-xs" />}
                  aria-label={gt`Manage account`}
                  title={gt`Manage account`}
                  onClick={() => setManaging("account")}
                >
                  <SettingsIcon className="size-3.5" />
                </MenuPrimitive.Item>
              ) : null}
            </div>
            {!session.user ? (
              <MenuItem
                disabled={signIn.busy || session.isPending}
                onClick={() => void signIn.start()}
              >
                <LogInIcon />
                <span>{signIn.busy ? gt`Signing in…` : gt`Sign in with Fide`}</span>
              </MenuItem>
            ) : null}
          </MenuGroup>

          {session.user ? (
            <>
              <MenuSeparator />
              <MenuGroup>
                <div className="flex items-center justify-between pe-1">
                  <MenuGroupLabel>
                    <T>Workspaces</T>
                  </MenuGroupLabel>
                  <AddWorkspaceMenu
                    submenu
                    disabled={signIn.busy || !isAuthenticated || !workspaces}
                    onSelect={setManaging}
                  />
                </div>
                {workspaces && workspaces.length > 0 ? (
                  <WorkspaceMenuItems
                    workspaces={workspaces}
                    activeId={activeWorkspace?.publicId}
                    disabled={signIn.busy}
                    selectWorkspace={selectWorkspace}
                  />
                ) : (
                  <MenuItem disabled>
                    <span className="text-muted-foreground">
                      {!convexConfigured
                        ? gt`Restart dev server for VITE_CONVEX_URL`
                        : isAuthenticated && workspaces
                          ? gt`No workspaces yet`
                          : gt`Loading…`}
                    </span>
                  </MenuItem>
                )}
              </MenuGroup>
            </>
          ) : null}

          {showT3Connect ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={() => void navigate({ to: "/settings/connections" })}>
                <span>{"T3 Connect"}</span>
                <span className="ms-auto text-xs text-muted-foreground">{t3Status}</span>
              </MenuItem>
            </>
          ) : null}
          <MenuSeparator />
          <MenuItem onClick={() => void navigate({ to: "/settings" })}>
            <SettingsIcon />
            <T>Application settings</T>
          </MenuItem>
          {session.user ? (
            <MenuItem disabled={signIn.busy} onClick={() => void signIn.signOut()}>
              <LogOutIcon />
              <span>{signIn.busy ? gt`Signing out…` : gt`Sign out of Fide`}</span>
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>

      <Dialog
        open={Boolean(signIn.approval || signIn.error)}
        onOpenChange={(open) => {
          if (!open) signIn.cancel();
        }}
      >
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              <T>Sign in with Fide</T>
            </DialogTitle>
            <DialogDescription>
              <T>Approve in your browser only if the codes match.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-3 text-center">
              {signIn.approval ? (
                <strong className="font-mono text-2xl tracking-wider">
                  {signIn.approval.code}
                </strong>
              ) : null}
              {signIn.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {signIn.error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            {signIn.approval ? (
              <Button
                variant="outline"
                onClick={() => void signIn.openBrowser(signIn.approval!.url)}
              >
                <T>Open browser again</T>
              </Button>
            ) : null}
            <Button variant="ghost" onClick={signIn.cancel}>
              <T>Cancel</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <FideManagementDialog
        open={managing !== null}
        initialPage={managing ?? "account"}
        onClose={() => setManaging(null)}
      />
    </>
  );
}
