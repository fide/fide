import { AccountMenuRow } from "./AccountMenuRow";
import type { ManagementEntry } from "./accountPage";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, LayersIcon, LogInIcon } from "lucide-react";
import { Suspense, useState } from "react";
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
import { cn } from "~/lib/utils";

import { useFideCloud } from "./useFideCloud";
import { useFideDesktopSignIn } from "./useFideDesktopSignIn";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import {
  FideManagementDialog,
  WorkspaceMenuItems,
  AddWorkspaceMenu,
  T3CodeLogo,
} from "./FideManagementDialog";
import { T3AccountMenu } from "./managementComponents";

const POPUP_CLASS = "w-60 [--popover:var(--background)]";

interface WorkspaceSelectorProps {
  readonly onBackdrop: boolean;
  readonly fullWidth?: boolean;
}

export function FideWorkspaceSelector(props: WorkspaceSelectorProps) {
  const { configured } = useFideCloud();
  if (!configured) return null;
  return <WorkspaceSelectorInner {...props} />;
}

function WorkspaceSelectorInner({ onBackdrop, fullWidth }: WorkspaceSelectorProps) {
  const gt = useGT();
  const {
    convexConfigured,
    session,
    isAuthenticated,
    workspaces,
    workspace: activeWorkspace,
    selectWorkspace,
  } = useFideCloud();
  const signIn = useFideDesktopSignIn();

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
                "relative z-10 inline-flex min-w-0 shrink items-center [-webkit-app-region:no-drag]",
                fullWidth ? "w-full" : "max-w-44 md:ml-[var(--workspace-titlebar-content-left)]",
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
          <span className={cn("truncate text-sm tracking-tight", fullWidth && "flex-1 text-start")}>
            {triggerLabel}
          </span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
        </MenuTrigger>
        <MenuPopup align="start" side="bottom" className={POPUP_CLASS}>
          {session.user ? (
            <>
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
              <MenuSeparator />
              <AccountMenuRow
                account="Fide"
                onManage={() => setManaging("account")}
                onSignOut={signIn.signOut}
                busy={signIn.busy}
              />
            </>
          ) : (
            <MenuItem
              disabled={signIn.busy || session.isPending}
              onClick={() => void signIn.start()}
            >
              <LogInIcon />
              <span>{signIn.busy ? gt`Signing in…` : gt`Sign in with Fide`}</span>
            </MenuItem>
          )}
          {hasCloudPublicConfig() ? (
            <Suspense
              fallback={
                <MenuItem disabled aria-busy="true">
                  <T3CodeLogo />
                </MenuItem>
              }
            >
              <T3AccountMenu onManage={() => setManaging("t3-profile")} />
            </Suspense>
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
