import type { FideWorkspace } from "@fide-work/auth";
import { signOutOfFide, useFideAuth, useFideSession } from "@fide-work/auth/react";
import { WorkspaceAvatar } from "@fide-work/ui";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useConvexAuth } from "convex/react";
import { CheckIcon, ChevronDownIcon, LogInIcon, LogOutIcon } from "lucide-react";
import { useState } from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";
import { fideCloudAuth } from "./FideCloudProvider";
import { FideNewWorkspaceMenuItem } from "./FideNewWorkspaceMenuItem";
import { FideWelcomeDialog } from "./FideWelcomeDialog";
import { FideWorkspaceDialog } from "./FideWorkspaceDialog";
import { switchToWorkspace, useFideActiveWorkspace } from "./useFideActiveWorkspace";

// Upstream menus fill with the theme's overlay surface; this one takes the theme's canvas so it
// matches the sidebar surface it opens over.
const POPUP_CLASS = "w-56 [--popover:var(--background)]";

/**
 * Account and workspace switcher for the main and settings sidebar footers. Renders nothing
 * without Fide Cloud. Set `compactBelowMd` in the settings sidebar so the collapsed mobile rail
 * keeps an icon trigger visible.
 */
export function FideAccountMenu({
  compactBelowMd = false,
  onNavigate,
}: {
  readonly compactBelowMd?: boolean;
  readonly onNavigate?: () => void;
}) {
  if (!fideCloudAuth) return null;
  return <FideAccount compactBelowMd={compactBelowMd} onNavigate={onNavigate} />;
}

function FideAccount({
  compactBelowMd,
  onNavigate,
}: {
  readonly compactBelowMd: boolean;
  readonly onNavigate: (() => void) | undefined;
}) {
  const session = useFideSession();
  const convex = useConvexAuth();
  if (session.isPending || convex.isLoading) return null;
  if (!session.data) return <SignInMenu compactBelowMd={compactBelowMd} />;
  // A session Convex rejects is reported, with its own sign out, on the Connections page.
  if (!convex.isAuthenticated) return null;
  const { name, email } = session.data.user;
  return (
    <SignedInMenu
      name={name}
      email={email}
      compactBelowMd={compactBelowMd}
      onNavigate={onNavigate}
    />
  );
}

/**
 * Opens the welcome dialog over the current page. Signing in unmounts this menu with the dialog,
 * so the dialog closes itself without a sync effect.
 */
function SignInMenu({ compactBelowMd }: { readonly compactBelowMd: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton aria-label="Sign in with Fide" onClick={() => setOpen(true)}>
            <LogInIcon />
            <span className={cn("truncate", compactBelowMd && "max-md:sr-only")}>
              Sign in with Fide
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <FideWelcomeDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function SignedInMenu({
  name,
  email,
  compactBelowMd,
  onNavigate,
}: {
  readonly name: string;
  readonly email: string;
  readonly compactBelowMd: boolean;
  readonly onNavigate: (() => void) | undefined;
}) {
  const { authClient } = useFideAuth();
  const navigate = useNavigate();
  const router = useRouter();
  const { workspaces, workspace: current } = useFideActiveWorkspace();
  const [signingOut, setSigningOut] = useState(false);
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!workspaces) return null;

  function openSettings(to: "/settings/workspace" | "/settings/members" | "/settings/account") {
    onNavigate?.();
    void navigate({ to, hash: "" });
  }

  function handleSwitchWorkspace(workspace: FideWorkspace) {
    if (signingOut || workspace.publicId === current?.publicId) return;
    onNavigate?.();
    switchToWorkspace(router, workspace);
  }

  async function signOut() {
    setSigningOut(true);
    setError(null);
    try {
      const result = await signOutOfFide(authClient);
      if (result.error) {
        setError(result.error.message || "Could not sign out. Try again.");
      } else {
        onNavigate?.();
        router.history.replace("/");
      }
    } catch {
      setError("Could not reach the sign-in service. Try again.");
    }
    setSigningOut(false);
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Menu>
          <MenuTrigger
            render={
              <SidebarMenuButton aria-label="Fide account and workspace" aria-busy={signingOut} />
            }
          >
            <WorkspaceAvatar
              seed={current?.publicId ?? email}
              icon={current?.icon}
              className="size-4 shrink-0"
            />
            <span className={cn("truncate", compactBelowMd && "max-md:sr-only")}>
              {current?.name ?? "No workspace"}
            </span>
            <ChevronDownIcon
              className={cn("ms-auto size-3.5", compactBelowMd && "max-md:hidden")}
            />
          </MenuTrigger>
          <MenuPopup align="start" side="top" className={POPUP_CLASS}>
            <MenuGroup>
              <MenuGroupLabel>
                <span className="flex min-w-0 flex-col gap-0.5">
                  {name && name !== email ? (
                    <span className="truncate text-foreground">{name}</span>
                  ) : null}
                  <span className="truncate font-normal">{email}</span>
                </span>
              </MenuGroupLabel>
            </MenuGroup>
            <MenuSeparator />
            {workspaces.length > 0 ? (
              <MenuSub>
                <MenuSubTrigger>Switch workspace</MenuSubTrigger>
                <MenuSubPopup className={POPUP_CLASS}>
                  {workspaces.map((workspace) => (
                    <MenuItem
                      key={workspace.publicId}
                      disabled={signingOut}
                      onClick={() => handleSwitchWorkspace(workspace)}
                    >
                      <WorkspaceAvatar
                        seed={workspace.publicId}
                        icon={workspace.icon}
                        className="size-4 shrink-0"
                      />
                      <span className="truncate">{workspace.name}</span>
                      {workspace.publicId === current?.publicId ? (
                        <CheckIcon className="ms-auto size-3.5" />
                      ) : null}
                    </MenuItem>
                  ))}
                  <MenuSeparator />
                  <FideNewWorkspaceMenuItem
                    disabled={signingOut}
                    onSelect={() => setWorkspaceDialogOpen(true)}
                  />
                </MenuSubPopup>
              </MenuSub>
            ) : (
              <FideNewWorkspaceMenuItem
                label="Create workspace"
                disabled={signingOut}
                onSelect={() => setWorkspaceDialogOpen(true)}
              />
            )}
            {current ? (
              <>
                <MenuItem disabled={signingOut} onClick={() => openSettings("/settings/workspace")}>
                  Workspace settings
                </MenuItem>
                <MenuItem disabled={signingOut} onClick={() => openSettings("/settings/members")}>
                  Members
                </MenuItem>
              </>
            ) : null}
            <MenuItem disabled={signingOut} onClick={() => openSettings("/settings/account")}>
              Account
            </MenuItem>
            <MenuSeparator />
            <MenuItem disabled={signingOut} onClick={() => void signOut()}>
              <LogOutIcon />
              {signingOut ? "Signing out…" : "Sign out"}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </SidebarMenuItem>
      <FideWorkspaceDialog
        open={workspaceDialogOpen}
        onClose={() => setWorkspaceDialogOpen(false)}
      />
      {error ? (
        <p role="alert" className="px-2 py-1 text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </SidebarMenu>
  );
}
