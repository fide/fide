import { DialogNavItem } from "./DialogNavItem";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronsUpDownIcon,
  CircleUserIcon,
  LayersIcon,
  PlusIcon,
  UserPlusIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react";
import { useQuery } from "convex/react";
import { AppleIcon, GitHubIcon, GoogleIcon } from "~/components/Icons";
import { RedactedSensitiveText } from "~/components/settings/RedactedSensitiveText";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuTrigger,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
} from "~/components/ui/menu";
import { SettingsRow, SettingsSection } from "./WorkspaceLayout";
import { useFideCloud } from "./useFideCloud";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { T3Wordmark } from "~/components/T3Wordmark";
import {
  accountPageScope,
  type ManagementEntry,
  type AddWorkspacePage,
  type AccountPage,
} from "./accountPage";
import { T3Account, WorkspaceTools } from "./managementComponents";
import type { T3AccountState } from "./T3Account";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Dialog, DialogPopup, DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { JoinWorkspace } from "./JoinWorkspace";
import { fideApi, fideErrorMessage, type FideWorkspace } from "./workspaceApi";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { FideWorkspaceDetails } from "./WorkspaceDetails";
import { WorkspaceMembers } from "./WorkspaceMembers";

export function WorkspaceMenuItems({
  workspaces,
  activeId,
  showBackChevron = false,
  disabled,
  selectWorkspace,
}: {
  readonly workspaces: readonly FideWorkspace[];
  readonly activeId: string | undefined;
  readonly showBackChevron?: boolean;
  readonly disabled?: boolean;
  readonly selectWorkspace: (id: string) => void;
}) {
  return workspaces.map((workspace) => (
    <MenuItem
      key={workspace.publicId}
      className="group/workspace"
      disabled={disabled}
      onClick={() => selectWorkspace(workspace.publicId)}
    >
      {showBackChevron && workspace.publicId !== activeId ? (
        <span className="-me-2 flex w-0 shrink-0 items-center overflow-hidden opacity-0 transition-[width,opacity] duration-150 ease-out group-hover/workspace:w-5 group-hover/workspace:opacity-100 motion-reduce:transition-none">
          <span className="sr-only">Switch workspace and close dialog</span>
          <ChevronLeftIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </span>
      ) : null}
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

export function FideIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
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
  );
}

export function T3CodeLogo() {
  return (
    <span className="inline-flex items-center gap-1 text-base font-bold tracking-tight">
      <T3Wordmark aria-label="T3" className="h-[1cap] w-auto" /> Code
    </span>
  );
}

export function FideLogo() {
  return (
    <span className="inline-flex items-center gap-2 font-bold leading-none tracking-tight">
      <FideIcon />
      Fide
    </span>
  );
}

const FideAccountSignIn = lazy(() =>
  import("./FideDesktopAccount").then((m) => ({ default: m.FideAccountSignIn })),
);

export function AddWorkspaceMenu({
  submenu = false,
  disabled,
  onSelect,
}: {
  readonly disabled?: boolean;
  readonly submenu?: boolean;
  readonly onSelect: (page: AddWorkspacePage) => void;
}) {
  const trigger = {
    "aria-label": "Add workspace",
    disabled,
    render: <Button variant="ghost" size="icon-xs" />,
    children: <PlusIcon className="size-3.5" />,
  };
  const actions = (
    <>
      <MenuItem onClick={() => onSelect("create")}>
        <PlusIcon />
        Create workspace…
      </MenuItem>
      <MenuItem onClick={() => onSelect("join")}>
        <UserPlusIcon />
        Join workspace…
      </MenuItem>
    </>
  );
  return submenu ? (
    <MenuSub>
      <MenuPrimitive.SubmenuTrigger {...trigger} nativeButton openOnHover={false} />
      <MenuSubPopup>{actions}</MenuSubPopup>
    </MenuSub>
  ) : (
    <Menu>
      <MenuTrigger {...trigger} />
      <MenuPopup align="end">{actions}</MenuPopup>
    </Menu>
  );
}

export function FideManagementDialog({
  initialPage = "account",
  open,
  onClose,
}: {
  readonly initialPage?: ManagementEntry;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const renderAccount = (t3?: T3AccountState) => (
    <FideManagement
      initialPage={initialPage}
      busy={busy}
      setBusy={setBusy}
      t3={t3}
      onClose={onClose}
    />
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup
        bottomStickOnMobile={false}
        className="h-[min(704px,calc(100dvh-2rem))] max-w-[880px] overflow-hidden [&>button]:end-3 [&>button]:top-3"
      >
        {open ? (
          <Suspense
            fallback={
              <p className="p-6" role="status">
                Loading…
              </p>
            }
          >
            {hasCloudPublicConfig() ? <T3Account>{renderAccount}</T3Account> : renderAccount()}
          </Suspense>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function FideManagement({
  t3,
  onClose,
  initialPage,
  busy,
  setBusy,
}: {
  readonly t3: T3AccountState | undefined;
  readonly onClose: () => void;
  readonly initialPage: ManagementEntry;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
}) {
  const {
    origin,
    session,
    workspace,
    workspaces,
    selectWorkspace,
    isAuthenticated,
    isAuthLoading,
    convexConfigured,
  } = useFideCloud();

  const pages = [
    { id: "account", label: "Profile", icon: <CircleUserIcon /> },
    { id: "details", label: "Workspace details", icon: <LayersIcon /> },
    { id: "members", label: "Members", icon: <UsersIcon /> },
    { id: "tools", label: "Tools", icon: <WrenchIcon /> },
  ] as const;
  const [page, setPage] = useState<AccountPage>(initialPage);
  const scope = accountPageScope(page, session.id, workspace?.publicId, t3?.userId);
  const selectedT3 = t3?.pages.find((item) => item.id === page);
  const signInT3 = t3 ? (
    <Button
      variant="ghost"
      size="sm"
      disabled={t3.loading}
      onClick={() => {
        onClose();
        t3.signIn();
      }}
    >
      {t3.loading ? "Loading…" : t3.failed ? "Retry T3 Connect" : "Sign in to T3 Connect"}
    </Button>
  ) : null;
  function navigationItem({
    id,
    label,
    icon,
  }: {
    id: AccountPage;
    label: string;
    icon: ReactNode;
  }) {
    return (
      <DialogNavItem
        key={id}
        active={page === id}
        icon={icon}
        label={label}
        onSelect={() => setPage(id)}
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background text-sm md:flex-row">
      <div className="shrink-0 bg-foreground/[0.025] px-3 py-4 md:w-[220px] md:overflow-y-auto md:pt-7">
        <div className="sr-only">
          <DialogTitle>Account</DialogTitle>
          <DialogDescription>Manage your account and workspaces.</DialogDescription>
        </div>
        <nav inert={busy} aria-label="Manage account" className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <div className="px-3 pb-2 pe-8 md:pe-3">
              <h3 className="flex items-center text-base">
                <FideLogo />
              </h3>
            </div>
            {session.user ? (
              <>
                {navigationItem(pages[0])}
                <div className="flex flex-col gap-2 pt-2">
                  <div className="flex items-center justify-between ps-3 pe-1 text-xs font-medium text-muted-foreground">
                    <span>Workspace</span>
                    <AddWorkspaceMenu
                      disabled={!isAuthenticated || !workspaces}
                      onSelect={setPage}
                    />
                  </div>
                  {workspace ? (
                    <Menu>
                      <MenuTrigger
                        aria-label="Switch workspace"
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
                            selectWorkspace={(id) => {
                              selectWorkspace(id);
                              if (page === "create" || page === "join") setPage("details");
                            }}
                          />
                        ) : null}
                      </MenuPopup>
                    </Menu>
                  ) : null}
                  {workspace ? (
                    <div className="flex flex-wrap gap-0.5 md:flex-col">
                      {pages.slice(1).map(navigationItem)}
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              navigationItem({
                id: "account",
                label: "Sign in with Fide",
                icon: <CircleUserIcon />,
              })
            )}
          </div>
          {t3 ? (
            <div className="flex flex-col gap-1 border-t pt-4">
              <div className="px-3 pb-2">
                <h3 className="flex items-center">
                  <T3CodeLogo />
                </h3>
              </div>
              <div className="flex flex-wrap gap-0.5 md:flex-col">
                {t3.pages.length ? t3.pages.map(navigationItem) : signInT3}
              </div>
            </div>
          ) : null}
        </nav>
      </div>
      <div
        key={scope.key}
        className="min-w-0 flex-1 space-y-6 bg-background p-5 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:rounded-s-xl md:p-8"
      >
        <RenderErrorBoundary
          fallback={
            <p role="alert">
              Could not load account settings. Check your access and reopen settings.
            </p>
          }
        >
          <Suspense fallback={<p role="status">Loading…</p>}>
            {!scope.fide ? (
              (selectedT3?.content ?? signInT3)
            ) : !session.user ? (
              <FideAccountSignIn />
            ) : !origin ? (
              <p role="alert">Set VITE_HOSTED_APP_URL to the Fide HTTPS origin to sign in.</p>
            ) : !convexConfigured ? (
              <p role="alert">Fide settings require VITE_CONVEX_URL.</p>
            ) : isAuthLoading ? (
              <p role="status">Connecting to Fide…</p>
            ) : !isAuthenticated ? (
              <p role="alert">
                Could not connect to Fide. Check your connection and sign in again.
              </p>
            ) : page === "account" ? (
              <MyAccount />
            ) : !workspaces ? (
              <p role="status">Loading workspaces…</p>
            ) : page === "join" ? (
              <JoinWorkspace
                origin={origin}
                busy={busy}
                setBusy={setBusy}
                onClose={() => setPage("account")}
                onJoined={(id) => {
                  selectWorkspace(id);
                  setPage("details");
                }}
              />
            ) : page === "create" || !workspace ? (
              <CreateWorkspace
                busy={busy}
                setBusy={setBusy}
                onClose={() => setPage("account")}
                onCreated={() => setPage("details")}
              />
            ) : page === "tools" ? (
              <WorkspaceTools workspace={workspace} onClose={onClose} />
            ) : page === "members" ? (
              <WorkspaceMembers workspace={workspace} />
            ) : (
              <FideWorkspaceDetails workspace={workspace} />
            )}
          </Suspense>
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
  const { session } = useFideCloud();
  const providers = useQuery(fideApi.auth.linkedSocialProviders, {});
  return (
    <SettingsSection title="My account">
      <SettingsRow
        title="Signed in as"
        control={
          <RedactedSensitiveText
            value={session.user?.email}
            ariaLabel="Toggle account email visibility"
            revealTooltip="Click to reveal email"
            hideTooltip="Click to hide email"
            className="max-w-full truncate"
          />
        }
      />
      <SettingsRow
        title="Connected accounts"
        control={
          providers === undefined ? (
            <span role="status">Loading…</span>
          ) : providers.length === 0 ? (
            <span className="text-muted-foreground">No social accounts linked</span>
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

function CreateWorkspace({
  busy,
  setBusy,
  onClose,
  onCreated,
}: {
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}) {
  const { createWorkspace } = useFideCloud();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  async function submit() {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      await createWorkspace(name.trim());
      onCreated();
    } catch (cause) {
      setError(fideErrorMessage(cause, "Could not create workspace."));
    }
    setBusy(false);
  }
  return (
    <SettingsSection title="Create workspace">
      <form
        className="grid grid-cols-1 gap-4 pt-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className="text-muted-foreground">Create a shared Fide workspace for your team.</p>
        <Input
          autoFocus
          required
          aria-label="Workspace name"
          placeholder="Workspace name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          disabled={busy}
          maxLength={80}
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create"}
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}
