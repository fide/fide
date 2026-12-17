import type { FideWorkspace } from "@fide-work/auth";
import {
  FideAccountSection,
  FideWorkspaceDetails,
  FideWorkspaceMembers,
  signOutOfFide,
  useFideAuth,
  useFideSession,
} from "@fide-work/auth/react";
import { WorkspaceAvatar } from "@fide-work/ui";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useAction, useConvexAuth, useMutation } from "convex/react";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { SettingsGroup } from "~/components/settings/SettingsGroup";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { isElectron } from "~/env";
import { ensureLocalApi } from "~/localApi";
import { fideCloudOrigin, isT3Desktop } from "./cloudConfig";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { type CloudHostKind, cloudApi, cloudErrorMessage, cloudHostLabel } from "./convexApi";
import { fideCloudAuth } from "./FideCloudProvider";
import {
  BoatHostLogo,
  E2bHostLogo,
  FideHostingProviderConnect,
  FideHostLogo,
  HostKindLogo,
  SpritesHostLogo,
} from "./FideHostingProviders";
import { FideNewWorkspaceMenuItem } from "./FideNewWorkspaceMenuItem";
import { FidePauseDefaultRow } from "./FidePauseDefaultRow";
import { FideWelcomeDialog } from "./FideWelcomeDialog";
import { FideWorkspaceDialog } from "./FideWorkspaceDialog";
import { GatewayGroupsSection } from "./gateway/GatewayGroupsSection";
import { switchToWorkspace, useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { useSignedInQuery } from "./useSignedInQuery";

function FideSignedInGate({
  title,
  children,
}: {
  readonly title: string;
  readonly children: () => ReactNode;
}) {
  if (!fideCloudAuth) {
    return (
      <SettingsSection title={title}>
        <SettingsRow
          title="Fide account unavailable"
          description="This build is not connected to Fide Cloud."
        />
      </SettingsSection>
    );
  }
  return <FideSignedInGateInner title={title}>{children}</FideSignedInGateInner>;
}

function FideSignedInGateInner({
  title,
  children,
}: {
  readonly title: string;
  readonly children: () => ReactNode;
}) {
  const session = useFideSession();
  const convex = useConvexAuth();
  const [signingIn, setSigningIn] = useState(false);

  if (session.isPending || (session.data && convex.isLoading)) {
    return (
      <SettingsSection title={title}>
        <SettingsRow title="Checking your Fide account…" />
      </SettingsSection>
    );
  }
  if (!session.data) {
    return (
      <>
        <SettingsSection title={title}>
          <SettingsRow
            title="Sign in with Fide"
            description="Sign in to manage your workspaces, members, sandbox hosting, and account."
            control={
              <Button size="sm" onClick={() => setSigningIn(true)}>
                Sign in with Fide
              </Button>
            }
          />
        </SettingsSection>
        <FideWelcomeDialog open={signingIn} onOpenChange={setSigningIn} />
      </>
    );
  }
  if (!convex.isAuthenticated) {
    return (
      <SettingsSection title={title}>
        <SettingsRow
          title="Could not verify your session"
          description="Your account is signed in, but Fide could not authenticate. Sign out and sign in again."
        />
      </SettingsSection>
    );
  }
  return children();
}

function FideWorkspaceSettingsScope({
  label,
  workspace,
  workspaces,
  onOpenWorkspaceDialog,
}: {
  readonly label: string;
  readonly workspace: FideWorkspace;
  readonly workspaces: readonly FideWorkspace[];
  readonly onOpenWorkspaceDialog: () => void;
}) {
  const router = useRouter();
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-3 text-sm text-muted-foreground sm:px-4">
      <span>{label}</span>
      <Menu>
        <MenuTrigger
          aria-label={`Switch workspace: ${workspace.name}`}
          render={<Button variant="outline" size="sm" />}
          className="min-w-0 max-w-[min(100%,18rem)]"
        >
          <WorkspaceAvatar seed={workspace.publicId} icon={workspace.icon} />
          <span className="min-w-0 truncate">{workspace.name}</span>
          <ChevronDownIcon
            aria-hidden
            strokeWidth={1.75}
            className="-me-0.5 size-3.5 shrink-0 text-muted-foreground opacity-70"
          />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuRadioGroup
            value={workspace.publicId}
            onValueChange={(publicId) => {
              const next = workspaces.find((candidate) => candidate.publicId === publicId);
              if (next && next.publicId !== workspace.publicId) switchToWorkspace(router, next);
            }}
          >
            {workspaces.map((choice) => (
              <MenuRadioItem key={choice.publicId} value={choice.publicId} closeOnClick>
                <span className="flex min-w-0 items-center gap-2">
                  <WorkspaceAvatar seed={choice.publicId} icon={choice.icon} />
                  <span className="min-w-0 flex-1 truncate">{choice.name}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <FideNewWorkspaceMenuItem onSelect={onOpenWorkspaceDialog} />
        </MenuPopup>
      </Menu>
    </p>
  );
}

/** Shows and switches the active Fide workspace at the top of Settings → Environments. */
export function FideEnvironmentsWorkspaceScope() {
  if (!fideCloudAuth) return null;
  return <FideEnvironmentsWorkspaceScopeInner />;
}

function FideEnvironmentsWorkspaceScopeInner() {
  const session = useFideSession();
  const convex = useConvexAuth();
  const { workspaces, workspace } = useFideActiveWorkspace();
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  if (!session.data || !convex.isAuthenticated || !workspaces || !workspace) return null;
  return (
    <>
      <FideWorkspaceSettingsScope
        label="Workspace"
        workspace={workspace}
        workspaces={workspaces}
        onOpenWorkspaceDialog={() => setWorkspaceDialogOpen(true)}
      />
      <FideWorkspaceDialog
        open={workspaceDialogOpen}
        onClose={() => setWorkspaceDialogOpen(false)}
      />
    </>
  );
}

export function FideWorkspaceSettingsPage() {
  return (
    <SettingsPageContainer>
      <FideSignedInGate title="Workspace">{() => <WorkspaceSettingsContent />}</FideSignedInGate>
    </SettingsPageContainer>
  );
}

function WorkspaceSettingsContent() {
  const { workspaces, workspace } = useFideActiveWorkspace();
  const createRequested = useLocation({
    select: (location) => location.hash === "create-workspace",
  });
  const navigate = useNavigate();
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  if (!workspaces) {
    return (
      <SettingsSection title="Workspace">
        <SettingsRow title="Loading workspace…" />
      </SettingsSection>
    );
  }
  return (
    <>
      {workspace ? (
        <>
          <FideWorkspaceSettingsScope
            label="Workspace details for"
            workspace={workspace}
            workspaces={workspaces}
            onOpenWorkspaceDialog={() => setWorkspaceDialogOpen(true)}
          />
          <FideWorkspaceDetails key={workspace.publicId} workspace={workspace} />
        </>
      ) : (
        <SettingsSection title="Workspace">
          <SettingsRow
            title="No workspace"
            description="Create a workspace or join with an invite link from a workspace owner."
            control={
              <Button size="sm" onClick={() => setWorkspaceDialogOpen(true)}>
                <PlusIcon />
                New workspace
              </Button>
            }
          />
        </SettingsSection>
      )}
      <FideWorkspaceDialog
        open={workspaceDialogOpen || createRequested}
        onClose={() => {
          setWorkspaceDialogOpen(false);
          if (createRequested) {
            void navigate({ hash: "", replace: true, resetScroll: false });
          }
        }}
      />
    </>
  );
}

export function FideMembersSettingsPage() {
  return (
    <SettingsPageContainer>
      <FideSignedInGate title="Members">{() => <MembersSettingsContent />}</FideSignedInGate>
    </SettingsPageContainer>
  );
}

function MembersSettingsContent() {
  const { workspaces, workspace } = useFideActiveWorkspace();
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  if (!workspaces) {
    return (
      <SettingsSection title="Members">
        <SettingsRow title="Loading workspace…" />
      </SettingsSection>
    );
  }
  if (!workspace) {
    return (
      <SettingsSection title="Members">
        <SettingsRow
          title="No workspace"
          description="Create or join a workspace to manage its members."
        />
      </SettingsSection>
    );
  }
  return (
    <>
      <FideWorkspaceSettingsScope
        label="Members in"
        workspace={workspace}
        workspaces={workspaces}
        onOpenWorkspaceDialog={() => setWorkspaceDialogOpen(true)}
      />
      <FideWorkspaceDialog
        open={workspaceDialogOpen}
        onClose={() => setWorkspaceDialogOpen(false)}
      />
      <FideWorkspaceMembers
        key={workspace.publicId}
        workspace={workspace}
        renderInviteAction={(props) => (
          <Button type="button" size="xs" variant="ghost-muted" {...props}>
            <PlusIcon className="size-3" />
            Invite member
          </Button>
        )}
      />
      <GatewayGroupsSection workspace={workspace} />
    </>
  );
}

export function FideHostingSettingsPage() {
  return (
    <SettingsPageContainer>
      <FideSignedInGate title="Hosting">{() => <HostingSettingsContent />}</FideSignedInGate>
    </SettingsPageContainer>
  );
}

function HostingSettingsContent() {
  const { workspaces, workspace } = useFideActiveWorkspace();
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  if (!workspaces) {
    return (
      <SettingsSection title="Sandbox hosting">
        <SettingsRow title="Loading workspace…" />
      </SettingsSection>
    );
  }
  if (!workspace) {
    return (
      <SettingsSection title="Sandbox hosting">
        <SettingsRow
          title="No workspace"
          description="Create or join a workspace to manage sandbox hosting."
        />
      </SettingsSection>
    );
  }
  return (
    <>
      <FideWorkspaceSettingsScope
        label="Hosting for"
        workspace={workspace}
        workspaces={workspaces}
        onOpenWorkspaceDialog={() => setWorkspaceDialogOpen(true)}
      />
      <FideWorkspaceDialog
        open={workspaceDialogOpen}
        onClose={() => setWorkspaceDialogOpen(false)}
      />
      {workspace.role !== "owner" ? (
        <>
          <SettingsSection title="Sandbox hosting" id="sandbox-hosting">
            <SettingsRow
              title="Managed by workspace owners"
              description={`Only a workspace owner can connect hosting accounts or change the default provider for ${workspace.name}.`}
            />
          </SettingsSection>
          <SettingsSection title="Defaults" id="sandbox-defaults">
            <FidePauseDefaultRow workspacePublicId={workspace.publicId} readOnly />
          </SettingsSection>
        </>
      ) : (
        <OwnerHostingSettings key={workspace.publicId} workspace={workspace} />
      )}
    </>
  );
}

type HostingEditor =
  | {
      readonly mode: "connect";
      readonly accountId: string | null;
      readonly hostKind: CloudHostKind;
      readonly name: string;
    }
  | {
      readonly mode: "rename";
      readonly accountId: string;
      readonly name: string;
    };

function OwnerHostingSettings({ workspace }: { readonly workspace: FideWorkspace }) {
  const workspacePublicId = workspace.publicId;
  const hosting = useSignedInQuery(cloudApi.hostingAccounts.settings, { workspacePublicId });
  const connect = useAction(cloudApi.hostingAccounts.connect);
  const beginOAuth = useAction(cloudApi.hostingAccounts.beginOAuth);
  const renameAccount = useMutation(cloudApi.hostingAccounts.rename);
  const setDefault = useMutation(cloudApi.hostingAccounts.setDefault);
  const disconnect = useMutation(cloudApi.hostingAccounts.disconnect);
  const [editor, setEditor] = useState<HostingEditor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(request: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await request();
      setEditor(null);
    } catch (cause) {
      setError(cloudErrorMessage(cause, "Could not update sandbox hosting. Try again."));
    }
    setBusy(false);
  }

  async function startBoatOAuth(accountId: string | null) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await beginOAuth({
        workspacePublicId,
        accountId,
        returnTo: "hosting",
        origin: window.location.origin,
      });
      window.location.assign(url);
    } catch (cause) {
      setError(cloudErrorMessage(cause, "Could not start Sign in with Boat. Try again."));
      setBusy(false);
    }
  }

  const accounts = hosting?.accounts ?? [];
  const boatOAuthEnabled = hosting?.boatOAuthEnabled ?? false;
  const isFideDefault = hosting?.defaultAccountId == null;
  const addingNew = editor?.mode === "connect" && editor.accountId === null;

  return (
    <>
      <SettingsSection
        title="Sandbox hosting"
        id="sandbox-hosting"
        variant="plain"
        headerAction={
          hosting !== undefined ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || editor !== null}
                  />
                }
              >
                <PlusIcon />
                Add account
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem
                  onClick={() => {
                    setError(null);
                    setEditor({ mode: "connect", accountId: null, hostKind: "boat", name: "Boat" });
                  }}
                >
                  <BoatHostLogo />
                  <span>Boat</span>
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setError(null);
                    setEditor({ mode: "connect", accountId: null, hostKind: "sprites", name: "" });
                  }}
                >
                  <SpritesHostLogo />
                  <span>Fly.io Sprites</span>
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    setError(null);
                    setEditor({ mode: "connect", accountId: null, hostKind: "e2b", name: "" });
                  }}
                >
                  <E2bHostLogo />
                  <span>E2B</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : undefined
        }
      >
        {hosting === undefined ? (
          <SettingsGroup>
            <SettingsRow title="Loading sandbox hosting…" />
          </SettingsGroup>
        ) : (
          <div className="space-y-3">
            {addingNew && editor ? (
              <FideHostingProviderConnect
                hostKind={editor.hostKind}
                boatOAuthEnabled={boatOAuthEnabled}
                busy={busy}
                error={error}
                onBeginBoatOAuth={() => startBoatOAuth(null)}
                onConnect={(input) =>
                  run(() =>
                    connect({
                      workspacePublicId,
                      accountId: null,
                      hostKind: input.hostKind,
                      name: input.name,
                      apiKey: input.apiKey,
                    }),
                  )
                }
                onCancel={() => {
                  setEditor(null);
                  setError(null);
                }}
              />
            ) : null}

            {!editor && error ? (
              <p role="alert" className="px-3 text-sm text-destructive sm:px-4">
                {error}
              </p>
            ) : null}

            <SettingsGroup>
              {hosting.fideHostedAvailable ? (
                <SettingsRow
                  title={
                    <span className="inline-flex items-center gap-2">
                      <FideHostLogo className="text-muted-foreground" />
                      <span>Fide-hosted</span>
                      {isFideDefault ? <Badge variant="secondary">Default</Badge> : null}
                    </span>
                  }
                  control={
                    !editor && !isFideDefault ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void run(() => setDefault({ workspacePublicId, accountId: null }))
                        }
                      >
                        Set as default
                      </Button>
                    ) : null
                  }
                />
              ) : accounts.length === 0 ? (
                <SettingsRow
                  title="No hosting accounts"
                  description="Add a Boat, Fly.io Sprites, or E2B account to create cloud sandboxes."
                />
              ) : null}
              {accounts.map((account) => {
                const editingThis = editor?.accountId === account.publicId;
                const isDefault = hosting.defaultAccountId === account.publicId;
                const isBoatOAuth = account.hostKind === "boat" && account.authKind === "oauth";
                const isExpired = account.authStatus === "expired";
                return (
                  <div key={account.publicId}>
                    <SettingsRow
                      title={
                        <span className="inline-flex items-center gap-2">
                          <HostKindLogo kind={account.hostKind} className="text-muted-foreground" />
                          <span>{`${cloudHostLabel(account.hostKind)} · ${account.name}`}</span>
                          {isDefault ? <Badge variant="secondary">Default</Badge> : null}
                          {isExpired ? <Badge variant="error">Expired</Badge> : null}
                        </span>
                      }
                      description={
                        isExpired
                          ? "Boat sign-in expired. Sign in again to keep using sandboxes on this account."
                          : undefined
                      }
                      control={
                        !editor ? (
                          <div className="flex flex-wrap gap-2">
                            {isBoatOAuth && isExpired && boatOAuthEnabled && !isElectron ? (
                              <Button
                                type="button"
                                size="sm"
                                disabled={busy}
                                onClick={() => void startBoatOAuth(account.publicId)}
                              >
                                Sign in to Boat again
                              </Button>
                            ) : null}
                            {!isDefault ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() =>
                                  void run(() =>
                                    setDefault({
                                      workspacePublicId,
                                      accountId: account.publicId,
                                    }),
                                  )
                                }
                              >
                                Set as default
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                setError(null);
                                setEditor({
                                  mode: "rename",
                                  accountId: account.publicId,
                                  name: account.name,
                                });
                              }}
                            >
                              Rename
                            </Button>
                            {!isBoatOAuth || !isExpired ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  setError(null);
                                  setEditor({
                                    mode: "connect",
                                    accountId: account.publicId,
                                    hostKind: account.hostKind,
                                    name: account.name,
                                  });
                                }}
                              >
                                {isBoatOAuth ? "Reconnect" : "Replace key"}
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void run(() =>
                                  disconnect({
                                    workspacePublicId,
                                    accountId: account.publicId,
                                  }),
                                )
                              }
                            >
                              Disconnect
                            </Button>
                          </div>
                        ) : null
                      }
                    />
                    {editingThis && editor?.mode === "rename" ? (
                      <div className="px-3 pb-3 sm:px-4">
                        <HostingAccountRenameForm
                          initialName={editor.name}
                          busy={busy}
                          error={error}
                          onSave={(name) =>
                            run(() =>
                              renameAccount({
                                workspacePublicId,
                                accountId: editor.accountId,
                                name,
                              }),
                            )
                          }
                          onCancel={() => {
                            setEditor(null);
                            setError(null);
                          }}
                        />
                      </div>
                    ) : null}
                    {editingThis && editor?.mode === "connect" ? (
                      <div className="px-3 pb-3 sm:px-4">
                        <FideHostingProviderConnect
                          hostKind={editor.hostKind}
                          initialName={editor.name}
                          replacing
                          boatOAuthEnabled={boatOAuthEnabled}
                          busy={busy}
                          error={error}
                          onBeginBoatOAuth={() => startBoatOAuth(editor.accountId)}
                          onConnect={(input) =>
                            run(() =>
                              connect({
                                workspacePublicId,
                                accountId: editor.accountId,
                                hostKind: input.hostKind,
                                name: input.name,
                                apiKey: input.apiKey,
                              }),
                            )
                          }
                          onCancel={() => {
                            setEditor(null);
                            setError(null);
                          }}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </SettingsGroup>
          </div>
        )}
      </SettingsSection>

      <SettingsSection title="Defaults" id="sandbox-defaults">
        <FidePauseDefaultRow workspacePublicId={workspacePublicId} />
      </SettingsSection>
    </>
  );
}

function HostingAccountRenameForm({
  initialName,
  busy,
  error,
  onSave,
  onCancel,
}: {
  readonly initialName: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSave: (name: string) => Promise<void>;
  readonly onCancel: () => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const name = String(new FormData(event.currentTarget).get("name")).trim();
    if (!name) return;
    void onSave(name);
  }

  return (
    <form
      onSubmit={submit}
      aria-busy={busy}
      className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs"
    >
      <label className="flex flex-col gap-1.5">
        <span className="font-medium text-foreground">Account label</span>
        <Input
          name="name"
          size="sm"
          defaultValue={initialName}
          maxLength={80}
          required
          disabled={busy}
          autoFocus
        />
      </label>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Saving…" : "Save name"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function FideAccountSettingsPage() {
  return (
    <SettingsPageContainer>
      <FideSignedInGate title="Account">{() => <AccountSettingsContent />}</FideSignedInGate>
    </SettingsPageContainer>
  );
}

function AccountSettingsContent() {
  const { authClient } = useFideAuth();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSignOut() {
    setSigningOut(true);
    setError(null);
    try {
      const result = await signOutOfFide(authClient);
      if (result.error) setError(result.error.message || "Could not sign out. Try again.");
      else router.history.replace("/");
    } catch {
      setError("Could not reach the sign-in service. Try again.");
    }
    setSigningOut(false);
  }

  return (
    <>
      {isT3Desktop ? (
        <SettingsSection title="Account">
          <SettingsRow
            title="Manage your Fide account"
            description="Edit your profile and sign-in methods in your browser."
            control={
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void ensureLocalApi()
                    .shell.openExternal(new URL("/settings/account", fideCloudOrigin()).href)
                    .catch(() => setError("Could not open account settings in your browser."))
                }
              >
                Open in browser
              </Button>
            }
          />
        </SettingsSection>
      ) : (
        <FideAccountSection />
      )}
      <SettingsSection title="Session" id="account-session">
        <SettingsRow
          title="Sign out"
          description={
            isT3Desktop
              ? "Sign out of Fide in this window. Your browser stays signed in."
              : "Sign out of your Fide account on this browser."
          }
          status={
            error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
            >
              {signingOut ? "Signing out…" : "Sign out"}
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}
