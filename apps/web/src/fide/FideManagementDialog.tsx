import { T, useGT } from "gt-react";
import { CheckIcon, ChevronsUpDownIcon, CircleUserIcon, LayersIcon, UsersIcon } from "lucide-react";
import { useQuery } from "convex/react";
import { AppleIcon, GitHubIcon, GoogleIcon } from "~/components/Icons";
import { Button } from "~/components/ui/button";
import { Menu, MenuTrigger, MenuItem, MenuPopup } from "~/components/ui/menu";
import { SettingsRow, SettingsSection } from "./WorkspaceLayout";
import { useFideCloud } from "./FideCloudProvider";
import { useState } from "react";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Dialog, DialogPopup, DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { fideApi, type FideWorkspace } from "./workspaceApi";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { FideWorkspaceDetails } from "./WorkspaceDetails";
import { WorkspaceMembers } from "./WorkspaceMembers";

export function WorkspaceMenuItems({
  workspaces,
  activeId,
  disabled,
  selectWorkspace,
}: {
  readonly workspaces: readonly FideWorkspace[];
  readonly activeId: string | undefined;
  readonly disabled?: boolean;
  readonly selectWorkspace: (id: string) => void;
}) {
  return workspaces.map((workspace) => (
    <MenuItem
      key={workspace.publicId}
      disabled={disabled}
      onClick={() => selectWorkspace(workspace.publicId)}
    >
      <WorkspaceAvatar
        seed={workspace.publicId}
        icon={workspace.icon}
        className="size-4 shrink-0"
      />
      <span className="truncate">{workspace.name}</span>
      {workspace.publicId === activeId ? <CheckIcon className="ms-auto size-3.5 shrink-0" /> : null}
    </MenuItem>
  ));
}

export function FideLogo() {
  return (
    <span className="inline-flex items-center gap-2 font-bold leading-none tracking-tight">
      <svg
        aria-hidden="true"
        viewBox="-2 -2 114 114"
        width="1.125em"
        height="1.125em"
        fill="currentColor"
      >
        <rect width="26" height="110" rx="13" />
        <rect x="42" width="68" height="26" rx="13" />
        <circle cx="55" cy="55" r="13" />
      </svg>
      <T>Fide</T>
    </span>
  );
}

export function FideManagementDialog({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const { session } = useFideCloud();
  return (
    <Dialog
      open={Boolean(open && session.user)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup
        bottomStickOnMobile={false}
        className="h-[min(704px,calc(100dvh-2rem))] max-w-[880px] overflow-hidden [&>button]:end-3 [&>button]:top-3"
      >
        {open && session.user ? <FideManagement key={session.user.id} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

function FideManagement() {
  const {
    workspace,
    workspaces,
    selectWorkspace,
    isAuthenticated,
    isAuthLoading,
    convexConfigured,
  } = useFideCloud();
  const gt = useGT();
  const pages = [
    { id: "account", label: gt`My account`, icon: CircleUserIcon },
    { id: "details", label: gt`Workspace details`, icon: LayersIcon },
    { id: "members", label: gt`Members`, icon: UsersIcon },
  ] as const;
  const [page, setPage] = useState<(typeof pages)[number]["id"]>("account");
  function navigationItem({ id, label, icon: Icon }: (typeof pages)[number]) {
    return (
      <button
        type="button"
        key={id}
        aria-current={page === id ? "page" : undefined}
        className="flex min-h-8 cursor-pointer items-center gap-3 rounded-lg px-3 text-start font-medium text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-foreground/[0.07] aria-[current=page]:text-info"
        onClick={() => setPage(id)}
      >
        <Icon className="size-3.5 shrink-0" />
        {label}
      </button>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background text-sm md:flex-row">
      <div className="flex shrink-0 flex-col gap-3 bg-foreground/[0.025] px-3 py-4 md:w-[220px] md:gap-6 md:overflow-y-auto md:pt-7">
        <div className="px-3 pe-8 md:pe-3">
          <DialogTitle>
            <span className="text-2xl">
              <FideLogo />
            </span>
          </DialogTitle>
          <DialogDescription className="mt-1">
            <T>Manage your account and workspaces.</T>
          </DialogDescription>
        </div>
        <nav aria-label={gt`Manage Fide`} className="flex flex-col gap-3 md:gap-5">
          {navigationItem(pages[0])}
          <div className="flex flex-col gap-2 border-t pt-3 md:pt-5">
            <span className="px-3 text-xs font-medium text-muted-foreground">
              <T>Workspace</T>
            </span>
            {workspace ? (
              <Menu>
                <MenuTrigger
                  aria-label={gt`Switch workspace`}
                  render={<Button variant="outline" className="w-full min-w-0" />}
                >
                  <WorkspaceAvatar
                    seed={workspace.publicId}
                    icon={workspace.icon}
                    className="size-5"
                  />
                  <span className="min-w-0 flex-1 truncate text-start">{workspace.name}</span>
                  <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </MenuTrigger>
                <MenuPopup align="start" className="w-60">
                  {workspaces ? (
                    <WorkspaceMenuItems
                      workspaces={workspaces}
                      activeId={workspace.publicId}
                      selectWorkspace={selectWorkspace}
                    />
                  ) : null}
                </MenuPopup>
              </Menu>
            ) : null}
            <div className="flex flex-wrap gap-0.5 md:flex-col">
              {pages.slice(1).map(navigationItem)}
            </div>
          </div>
        </nav>
      </div>
      <div
        key={page === "account" ? page : page + workspace?.publicId}
        className="min-w-0 flex-1 space-y-6 bg-background p-5 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:rounded-s-xl md:p-8"
      >
        <RenderErrorBoundary
          fallback={
            <p role="alert">
              <T>Could not load Fide settings. Check your access and reopen settings.</T>
            </p>
          }
        >
          {!convexConfigured ? (
            <p role="alert">
              <T>Fide settings require VITE_CONVEX_URL.</T>
            </p>
          ) : isAuthLoading ? (
            <p role="status">
              <T>Connecting to Fide…</T>
            </p>
          ) : !isAuthenticated ? (
            <p role="alert">
              <T>Could not connect to Fide. Check your connection and sign in again.</T>
            </p>
          ) : page === "account" ? (
            <MyAccount />
          ) : !workspaces ? (
            <p role="status">
              <T>Loading workspaces…</T>
            </p>
          ) : !workspace ? (
            <p>
              <T>Create or join a workspace from the sidebar to manage its settings.</T>
            </p>
          ) : page === "members" ? (
            <WorkspaceMembers workspace={workspace} />
          ) : (
            <FideWorkspaceDetails workspace={workspace} />
          )}
        </RenderErrorBoundary>
      </div>
    </div>
  );
}

const socialMethods = {
  github: { name: "GitHub", Icon: GitHubIcon },
  google: { name: "Google", Icon: GoogleIcon },
  apple: { name: "Apple", Icon: AppleIcon },
};

function MyAccount() {
  const gt = useGT();
  const { session } = useFideCloud();
  const providers = useQuery(fideApi.auth.linkedSocialProviders, {});
  return (
    <SettingsSection title={gt`My account`}>
      <SettingsRow title={gt`Signed in as`} control={<span>{session.user?.email}</span>} />
      <SettingsRow
        title={gt`Connected accounts`}
        control={
          providers === undefined ? (
            <span role="status">{gt`Loading…`}</span>
          ) : providers.length === 0 ? (
            <span className="text-muted-foreground">{gt`No social accounts linked`}</span>
          ) : (
            <ul className="space-y-3">
              {providers.map((provider) => {
                const { name, Icon } = socialMethods[provider];
                return (
                  <li key={provider} className="flex items-center gap-2">
                    <Icon className="size-4" />
                    {name}
                  </li>
                );
              })}
            </ul>
          )
        }
      />
    </SettingsSection>
  );
}
