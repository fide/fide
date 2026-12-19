import { UserButton, useAuth } from "@clerk/react";
import { T, useGT, useMessages } from "gt-react";
import { LogInIcon, RotateCwIcon, SettingsIcon } from "lucide-react";

import { useState } from "react";
import { useFideCloud } from "~/fide/FideCloudProvider";
import { FideManagementDialog } from "~/fide/FideManagementDialog";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { retryClerkLoad, useClerkLoadFailed } from "./clerkLoadFailure";
import { T3_CONNECT_ACCOUNT_PAGES } from "./T3ConnectAccountPages";
import { useT3ConnectAuthPrompt } from "./useT3ConnectAuthPrompt";

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarAvatar />;
}

function ConfiguredT3ConnectSidebarAvatar() {
  const { isLoaded, isSignedIn } = useAuth();
  const m = useMessages();
  const gt = useGT();
  const { configured } = useFideCloud();
  const [open, setOpen] = useState(false);

  if (!isLoaded || !isSignedIn) return null;

  return (
    <>
      <UserButton
        appearance={{
          elements: {
            ...(configured
              ? { userButtonPopoverActionButton__manageAccount: { display: "none" } }
              : {}),
            avatarBox: "size-7",
            // Clerk's unlayered trigger reset (padding, radius, background) beats layered utilities.
            userButtonTrigger: "mb-1! rounded-lg! p-1! hover:bg-sidebar-row-hover!",
          },
        }}
      >
        {configured ? (
          <UserButton.MenuItems>
            <UserButton.Action
              label={gt`Manage account`}
              labelIcon={<SettingsIcon className="size-4" />}
              onClick={() => setOpen(true)}
            />
          </UserButton.MenuItems>
        ) : (
          T3_CONNECT_ACCOUNT_PAGES.map((page) => (
            <UserButton.UserProfilePage
              key={page.url}
              label={m(page.label)}
              labelIcon={page.icon}
              url={page.url}
            >
              {page.content}
            </UserButton.UserProfilePage>
          ))
        )}
      </UserButton>
      {configured && open ? (
        <FideManagementDialog open initialPage="t3-profile" onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn } = useAuth();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  if (loadFailed) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={retryClerkLoad}>
            <RotateCwIcon />
            <span>
              <T>Retry T3 Connect</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }
  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={openAuthPrompt}>
          <LogInIcon />
          <span>
            <T>Sign in to T3 Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
