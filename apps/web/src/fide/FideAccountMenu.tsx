import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  UserPlusIcon,
  LayersIcon,
  LogInIcon,
  LogOutIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import { type FormEvent, useState } from "react";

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
import { Input } from "~/components/ui/input";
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
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { useFideDesktopSignIn } from "./useFideDesktopSignIn";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { FideLogo, FideManagementDialog, WorkspaceMenuItems } from "./FideManagementDialog";
import { JoinWorkspace } from "./JoinWorkspace";

const POPUP_CLASS = "w-60 [--popover:var(--background)]";

export function FideWorkspaceSelector({ onBackdrop }: { readonly onBackdrop: boolean }) {
  const { configured } = useFideCloud();
  if (!configured) return null;
  return <WorkspaceSelectorInner onBackdrop={onBackdrop} />;
}

function WorkspaceSelectorInner({ onBackdrop }: { readonly onBackdrop: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { origin, convexConfigured, session, isAuthenticated } = useFideCloud();
  const {
    workspaces,
    workspace: activeWorkspace,
    selectWorkspace,
    createWorkspace,
  } = useFideActiveWorkspace();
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

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState("");

  const [managing, setManaging] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  async function handleCreateWorkspace(event: FormEvent) {
    event.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || createBusy) return;
    setCreateBusy(true);
    setCreateError("");
    try {
      await createWorkspace(trimmed);
      setNewName("");
      setCreateOpen(false);
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : gt`Could not create workspace.`);
    } finally {
      setCreateBusy(false);
    }
  }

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
            <MenuGroupLabel>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-xs font-semibold text-foreground">
                  <FideLogo />
                </span>
                {session.user ? (
                  <span className="truncate font-normal text-muted-foreground">
                    {session.user.email}
                  </span>
                ) : (
                  <span className="font-normal text-muted-foreground">
                    <T>Shared workspaces</T>
                  </span>
                )}
              </span>
            </MenuGroupLabel>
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
                <MenuGroupLabel>
                  <T>Workspaces</T>
                </MenuGroupLabel>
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
                <MenuItem
                  disabled={signIn.busy || !isAuthenticated}
                  onClick={() => {
                    setCreateError("");
                    setNewName("");
                    setCreateOpen(true);
                  }}
                >
                  <PlusIcon />
                  <T>Create workspace…</T>
                </MenuItem>
              </MenuGroup>

              <MenuItem disabled={!isAuthenticated} onClick={() => setJoinOpen(true)}>
                <UserPlusIcon />
                <T>Join workspace…</T>
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => setManaging(true)}>
                <SettingsIcon />
                <T>Manage Fide</T>
              </MenuItem>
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

      <FideManagementDialog open={managing} onClose={() => setManaging(false)} />
      {origin && isAuthenticated && joinOpen ? (
        <JoinWorkspace
          origin={origin}
          onClose={() => setJoinOpen(false)}
          onJoined={selectWorkspace}
        />
      ) : null}

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!createBusy) setCreateOpen(open);
        }}
      >
        <DialogPopup className="max-w-sm">
          <form onSubmit={(event) => void handleCreateWorkspace(event)}>
            <DialogHeader>
              <DialogTitle>
                <T>Create workspace</T>
              </DialogTitle>
              <DialogDescription>
                <T>Create a shared Fide workspace for your team.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="grid gap-2">
                <Input
                  autoFocus
                  placeholder={gt`Workspace name`}
                  value={newName}
                  onChange={(event) => setNewName(event.currentTarget.value)}
                  disabled={createBusy}
                  maxLength={80}
                />
                {createError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {createError}
                  </p>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={createBusy}
                onClick={() => setCreateOpen(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button type="submit" disabled={createBusy || !newName.trim()}>
                {createBusy ? gt`Creating…` : gt`Create`}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
