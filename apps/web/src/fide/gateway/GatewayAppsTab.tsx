import { AddAppMenu } from "./AddAppMenu";
import { AppCatalogDialog } from "./AppCatalogDialog";
import { CreateAppDialog } from "./app/CreateAppDialog";
import { ImportMcpDialog } from "./ImportMcpDialog";
import { ConnectAccountDialog } from "./GatewayAccountsTab";
import {
  collectConnectTargets,
  displayAccountLabel,
  sameName,
  type GatewayConnectTarget,
} from "./gatewayAccounts.logic";
import { GatewayAccountDialog } from "./GatewayAccountDialog";
import { ToolsLoading } from "../ToolsLoading";
import { GatewayAppDialog, type AppSection } from "./app/GatewayAppDialog";
import { GatewayTable, gatewayRow } from "./GatewayTable";
import { useGatewayAtoms } from "./gatewayQueries";
import type { FideWorkspace } from "../workspaceApi";
import { useFideCloud } from "../useFideCloud";
import { ChevronRightIcon } from "lucide-react";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  audienceGroupIds,
  audienceKindLabel,
  buildAppAudience,
  appIssue,
  describeAppAudience,
  describeAudienceSaveFailure,
  describeAppSource,
  describeGroupAccessLossWarning,
  formatGatewayErrorSummary,
  listAppAccountRequirements,
  GATEWAY_APP_AUDIENCE_OPTIONS,
  parseAudienceKind,
  rebuildGroupEditor,
  resolveAppCreatorName,
  reviewGroupEditor,
  sameGroupSelection,
  groupGatewayApps,
  startGroupEditor,
  appAccounts,
  toggleGroupSelection,
  type GatewayAppAudienceSaveFailure,
  type GroupEditorState,
  type GroupSelectionReview,
} from "./gatewayApps.logic";
import { GatewayAppIcon } from "./GatewayAppIcon";
import { catalogIconsByPackage, isBuiltInFideApp, resolveAppIcon } from "./gatewayAppIcon.logic";
import { gatewayClient } from "./gatewayClient";
import { useGatewayQuery } from "./gatewayQueries";
import type {
  GatewayAppAccess,
  GatewayAppAccountLink,
  GatewayAppAccountRequirement,
  GatewayAppAudience,
  GatewayLinkedAccountSignIn,
  GatewayResourceApp,
} from "./gatewaySchemas";
import { GatewayErrorState } from "./GatewayErrorState";

interface BoundAccountsLoadState {
  readonly loading: boolean;
  readonly links: readonly GatewayAppAccountLink[];
  readonly requirementsByName: ReadonlyMap<string, GatewayAppAccountRequirement>;
  readonly error: string | null;
}

interface UninstallTarget {
  readonly appId: string;
  readonly name: string;
}

function AppText({ text, className }: { text: string; className: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={className} tabIndex={0} />}>{text}</TooltipTrigger>
      <TooltipPopup>{text}</TooltipPopup>
    </Tooltip>
  );
}

function AppAccountCount({
  shared,
  personal,
  onOpen,
}: {
  shared: readonly string[];
  personal: readonly string[];
  onOpen: () => void;
}) {
  const count = shared.length + personal.length;
  const noun = count === 1 ? "account" : "accounts";
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={`${count} linked ${noun}`}
            className="relative cursor-pointer rounded-sm tabular-nums hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={onOpen}
          />
        }
      >
        {count}
        <span className="@min-[42rem]/gateway:hidden"> {noun}</span>
      </TooltipTrigger>
      <TooltipPopup>
        {count === 0 && "No accounts linked"}
        {shared.length > 0 && <p>Shared: {shared.map(displayAccountLabel).join(", ")}</p>}
        {personal.length > 0 && <p>Yours: {personal.map(displayAccountLabel).join(", ")}</p>}
      </TooltipPopup>
    </Tooltip>
  );
}

function signInStateDisplay(signIn: GatewayLinkedAccountSignIn): {
  readonly label: string;
  readonly variant: "success" | "warning" | "outline";
} {
  switch (signIn.state) {
    case "saved":
      return { label: "Saved", variant: "success" };
    case "reconnect":
      return { label: "Reconnect needed", variant: "warning" };
    case "unavailable":
      return { label: "Unavailable", variant: "outline" };
  }
}

async function loadAppBoundAccounts(
  workspacePublicId: string,
  entry: GatewayResourceApp,
  scope: "app" | "user",
  signal: AbortSignal,
): Promise<BoundAccountsLoadState | null> {
  const appReqs = listAppAccountRequirements(entry.app).filter((req) => req.scope === scope);
  const [linksResult, requirementResults] = await Promise.all([
    gatewayClient.listAppAccountLinks(workspacePublicId, entry.app.id, scope, { signal }),
    Promise.all(
      appReqs.map(async (req) => {
        const res = await gatewayClient.getAppAccountRequirement(
          workspacePublicId,
          entry.app.id,
          scope,
          req.requirement,
          { signal },
        );
        return [req.requirement, res] as const;
      }),
    ),
  ]);
  if (signal.aborted) return null;

  if (!linksResult.ok) {
    return {
      loading: false,
      links: [],
      requirementsByName: new Map(),
      error: formatGatewayErrorSummary(linksResult.error),
    };
  }

  const requirementsByName = new Map<string, GatewayAppAccountRequirement>();
  for (const [reqName, res] of requirementResults) {
    if (!res.ok)
      return {
        loading: false,
        links: [],
        requirementsByName: new Map(),
        error: formatGatewayErrorSummary(res.error),
      };
    requirementsByName.set(reqName, res.data);
  }

  return {
    loading: false,
    links: linksResult.data,
    requirementsByName,
    error: null,
  };
}

function BoundAccounts({
  scope,
  workspacePublicId,
  entry,
  onChanged,
}: {
  readonly scope: "app" | "user";
  readonly workspacePublicId: string;
  readonly entry: GatewayResourceApp;
  readonly onChanged: () => void;
}) {
  const [connect, setConnect] = useState<{
    target: GatewayConnectTarget;
    replace: { id: string; label: string; method: string };
  }>();
  const targets = collectConnectTargets([entry]).filter((target) => target.scope === scope);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [state, setState] = useState<BoundAccountsLoadState>({
    loading: true,
    links: [],
    requirementsByName: new Map(),
    error: null,
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [mutationKey, setMutationKey] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [manySelections, setManySelections] = useState<Record<string, string>>({});

  const reloadBoundAccounts = () => {
    setState((prev) => ({ ...prev, loading: true, error: null }));
    setReloadToken((token) => token + 1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound app-level accounts and eligible workspace accounts when the dialog opens
  useEffect(() => {
    if (reloadToken < 0) return;
    const controller = new AbortController();
    void loadAppBoundAccounts(workspacePublicId, entry, scope, controller.signal).then((next) => {
      if (next !== null) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [workspacePublicId, entry, scope, reloadToken]);

  const handleLinkAccount = async (requirement: string, accountId: string) => {
    if (!accountId || mutationKey !== null) return;
    setMutationKey(`link:${requirement}:${accountId}`);
    setMutationError(null);
    const result = await gatewayClient.linkAppAccount(
      workspacePublicId,
      entry.app.id,
      scope,
      requirement,
      accountId,
    );
    setMutationKey(null);
    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setMutationError(message);
      toastManager.add({
        type: "error",
        title: "Could not bind account",
        description: message,
      });
      return;
    }
    setManySelections((prev) => ({ ...prev, [requirement]: "" }));
    toastManager.add({
      type: "success",
      title: `Bound ${result.data.account.label || "account"} to ${entry.app.name}`,
    });
    reloadBoundAccounts();
    onChanged();
  };

  const handleUnlinkAccount = async (requirement: string, accountId: string, label: string) => {
    if (mutationKey !== null) return;
    setMutationKey(`unlink:${requirement}:${accountId}`);
    setMutationError(null);
    const result = await gatewayClient.unlinkAppAccount(
      workspacePublicId,
      entry.app.id,
      scope,
      requirement,
      accountId,
    );
    setMutationKey(null);
    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setMutationError(message);
      toastManager.add({
        type: "error",
        title: "Could not unlink account",
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: `Unlinked ${label} from ${entry.app.name}`,
    });
    reloadBoundAccounts();
    onChanged();
  };

  const appReqs = listAppAccountRequirements(entry.app).filter((req) => req.scope === scope);
  const declaredReqNames = new Set(appReqs.map((req) => req.requirement));
  const extraLinks = state.links.filter((link) => !declaredReqNames.has(link.requirement));

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {scope === "app"
          ? "Shared accounts are used by everyone who runs this app."
          : "Personal accounts are used when you run this app."}
      </p>
      {mutationError ? (
        <p role="alert" className="text-xs text-destructive">
          {mutationError}
        </p>
      ) : null}

      {connect && (
        <ConnectAccountDialog
          replace={connect.replace}
          workspacePublicId={workspacePublicId}
          targets={[connect.target]}
          blockedTargets={[]}
          onOpenChange={(open) => {
            if (!open) setConnect(undefined);
          }}
          onConnected={() => {
            reloadBoundAccounts();
            onChanged();
          }}
        />
      )}
      {accountId && (
        <GatewayAccountDialog
          workspace={workspacePublicId}
          accountId={accountId}
          onClose={() => setAccountId(null)}
          onSaved={() => {
            reloadBoundAccounts();
            onChanged();
          }}
        />
      )}
      {state.loading ? (
        <ToolsLoading label="Loading bound accounts" />
      ) : state.error ? (
        <div className="space-y-2">
          <p role="alert" className="text-xs text-destructive">
            {state.error}
          </p>
          <Button size="sm" variant="outline" onClick={reloadBoundAccounts}>
            Retry
          </Button>
        </div>
      ) : appReqs.length === 0 && extraLinks.length === 0 ? (
        <p className="text-sm text-muted-foreground">No accounts needed.</p>
      ) : (
        <div className="space-y-4">
          {appReqs.map((req) => {
            const detail = state.requirementsByName.get(req.requirement);
            const reqLinks = state.links.filter((link) => link.requirement === req.requirement);
            const eligibleAccounts = detail?.accounts ?? [];
            const unlinkedEligible = eligibleAccounts.filter((item) => !item.linked);
            const currentSingleLink = reqLinks[0] ?? null;
            const busy = mutationKey !== null;
            const target = targets.find((t) => t.requirement === req.requirement);

            return (
              <div
                key={req.requirement}
                className="space-y-2.5 rounded-lg border border-border p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-foreground">{req.providerName}</span>
                    {!sameName(req.requirement, req.providerName) && (
                      <Badge variant="outline" size="sm">
                        {req.requirement}
                      </Badge>
                    )}
                  </div>
                  {req.cardinality === "one" && (
                    <span className="text-xs text-muted-foreground">Single account</span>
                  )}
                </div>

                {reqLinks.length > 0 ? (
                  <div className="space-y-1.5">
                    {reqLinks.map((link) => {
                      const signIn = signInStateDisplay(link.signIn);
                      const label = link.account.label || req.providerName;
                      const unlinkingThis =
                        mutationKey === `unlink:${req.requirement}:${link.account.id}`;
                      return (
                        <div
                          key={link.account.id}
                          className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              className="truncate cursor-pointer text-xs font-medium text-foreground hover:underline"
                              disabled={mutationKey !== null}
                              onClick={() => setAccountId(link.account.id)}
                            >
                              {label}
                            </button>
                            <Badge variant={signIn.variant} size="sm">
                              {signIn.label}
                            </Badge>
                          </div>
                          {target && (
                            <Button
                              className="ms-auto"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setConnect({ target, replace: link.account })}
                            >
                              Reconnect
                            </Button>
                          )}
                          <Button
                            size="xs"
                            variant="ghost-muted"
                            disabled={busy}
                            onClick={() =>
                              void handleUnlinkAccount(req.requirement, link.account.id, label)
                            }
                          >
                            {unlinkingThis ? "Unlinking…" : "Unlink"}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">No account bound yet.</p>
                )}

                {req.cardinality === "one" ? (
                  eligibleAccounts.length > 0 ? (
                    <div className="space-y-1">
                      <Label htmlFor={`bind-single-${scope}-${req.requirement}`}>
                        {currentSingleLink ? "Switch account" : "Link account"}
                      </Label>
                      <Select
                        value={currentSingleLink?.account.id ?? ""}
                        disabled={busy}
                        onValueChange={(value) => {
                          if (
                            typeof value === "string" &&
                            value.length > 0 &&
                            value !== currentSingleLink?.account.id
                          ) {
                            void handleLinkAccount(req.requirement, value);
                          }
                        }}
                      >
                        <SelectTrigger id={`bind-single-${scope}-${req.requirement}`} size="sm">
                          <SelectValue placeholder={`Choose a ${req.providerName} account`}>
                            {currentSingleLink
                              ? currentSingleLink.account.label || req.providerName
                              : undefined}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {eligibleAccounts.map((candidate) => (
                            <SelectItem key={candidate.account.id} value={candidate.account.id}>
                              {candidate.account.label || req.providerName}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No eligible {req.providerName} accounts available. Connect one in the Accounts
                      tab first.
                    </p>
                  )
                ) : unlinkedEligible.length > 0 ? (
                  <div className="flex items-end gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <Label htmlFor={`bind-many-${scope}-${req.requirement}`}>Add account</Label>
                      <Select
                        value={manySelections[req.requirement] ?? ""}
                        disabled={busy}
                        onValueChange={(value) => {
                          if (typeof value === "string") {
                            setManySelections((prev) => ({
                              ...prev,
                              [req.requirement]: value,
                            }));
                          }
                        }}
                      >
                        <SelectTrigger id={`bind-many-${scope}-${req.requirement}`} size="sm">
                          <SelectValue placeholder={`Choose a ${req.providerName} account`} />
                        </SelectTrigger>
                        <SelectPopup>
                          {unlinkedEligible.map((candidate) => (
                            <SelectItem key={candidate.account.id} value={candidate.account.id}>
                              {candidate.account.label || req.providerName}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !(manySelections[req.requirement] ?? "")}
                      onClick={() =>
                        void handleLinkAccount(
                          req.requirement,
                          manySelections[req.requirement] ?? "",
                        )
                      }
                    >
                      Link
                    </Button>
                  </div>
                ) : eligibleAccounts.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No eligible {req.providerName} accounts available. Connect one in Settings →
                    Tools → Accounts first.
                  </p>
                ) : null}
              </div>
            );
          })}

          {extraLinks.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <span className="text-xs font-medium text-muted-foreground">
                Other bound accounts
              </span>
              {extraLinks.map((link) => {
                const label = link.account.label || link.account.provider;
                const unlinkingThis =
                  mutationKey === `unlink:${link.requirement}:${link.account.id}`;
                return (
                  <div
                    key={`${link.requirement}:${link.account.id}`}
                    className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5"
                  >
                    <button
                      type="button"
                      className="truncate cursor-pointer text-xs font-medium text-foreground hover:underline"
                      disabled={mutationKey !== null}
                      onClick={() => setAccountId(link.account.id)}
                    >
                      {label} · {link.requirement}
                    </button>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      disabled={mutationKey !== null}
                      onClick={() =>
                        void handleUnlinkAccount(link.requirement, link.account.id, label)
                      }
                    >
                      {unlinkingThis ? "Unlinking…" : "Unlink"}
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function AppGroupsEditor({
  groups,
  groupsState,
  seesAllGroups,
  selected,
  review,
  accessLossWarning,
  error,
  saving,
  unchanged,
  onToggle,
  onRemoveUnavailable,
  onSave,
  onCancel,
}: {
  readonly groups: readonly { readonly id: string; readonly name: string }[];
  readonly groupsState: "loading" | "error" | "ready";
  readonly seesAllGroups: boolean;
  readonly selected: readonly string[];
  readonly review: GroupSelectionReview;
  readonly accessLossWarning: string | null;
  readonly error: string | null;
  readonly saving: boolean;
  readonly unchanged: boolean;
  readonly onToggle: (groupId: string, checked: boolean) => void;
  readonly onRemoveUnavailable: () => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}) {
  const unavailable = review.unavailable.length;
  const hidden = review.hidden.length;
  return (
    <div className="mt-3 space-y-2">
      {groupsState === "loading" ? (
        <ToolsLoading label="Loading groups" />
      ) : groupsState === "error" ? (
        <p role="alert" className="text-xs text-destructive">
          Could not load groups. Refresh apps and try again.
        </p>
      ) : groups.length === 0 ? (
        seesAllGroups ? (
          <p className="text-xs text-muted-foreground">This workspace has no groups yet.</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Ask a workspace owner or admin to add you to a group.
          </p>
        )
      ) : (
        <fieldset className="min-w-0 space-y-1" disabled={saving}>
          <legend className="sr-only">Groups that can use this app</legend>
          {groups.map((group) => (
            <label key={group.id} className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={selected.includes(group.id)}
                onCheckedChange={(checked) => onToggle(group.id, checked === true)}
              />
              <span className="min-w-0 truncate">{group.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      {groupsState === "ready" && unavailable > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-warning-foreground">
            {unavailable === 1
              ? "1 selected group no longer exists or you are no longer in it."
              : `${unavailable} selected groups no longer exist or you are no longer in them.`}
          </p>
          <Button size="xs" variant="outline" disabled={saving} onClick={onRemoveUnavailable}>
            Remove from selection
          </Button>
        </div>
      ) : null}
      {groupsState === "ready" && hidden > 0 ? (
        <p className="text-xs text-muted-foreground">
          {hidden === 1
            ? "This app is also shared with 1 group you are not in, "
            : `This app is also shared with ${hidden} groups you are not in, `}
          so only a workspace owner or admin can change its groups.
        </p>
      ) : null}
      {groupsState === "ready" && accessLossWarning ? (
        <p className="text-xs text-warning-foreground">{accessLossWarning}</p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        {hidden === 0 ? (
          <Button
            size="sm"
            disabled={
              saving ||
              unchanged ||
              groupsState !== "ready" ||
              selected.length === 0 ||
              unavailable > 0
            }
            onClick={onSave}
          >
            {saving ? "Saving…" : "Save groups"}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost-muted" disabled={saving} onClick={onCancel}>
          {hidden === 0 ? "Cancel" : "Close"}
        </Button>
      </div>
    </div>
  );
}

export function GatewayAppsTab({ workspace }: { readonly workspace: FideWorkspace }) {
  const { session } = useFideCloud();
  const currentUserId = session.user?.id ?? null;
  const query = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayDirectoryAtom(workspace.publicId),
  );
  // Access saved here, shown until the cache holds a newer revision than the one it replaced.
  const [accessOverrides, setAccessOverrides] = useState<
    ReadonlyMap<string, { readonly fromRevision: string; readonly access: GatewayAppAccess }>
  >(new Map());
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [importMcpOpen, setImportMcpOpen] = useState(false);
  const openApp = useLocation({ select: (location) => location.state.fideOpenApp });
  const [detail, setDetail] = useState<{
    workspace: string;
    id: string;
    section: AppSection;
  } | null>(openApp?.workspace === workspace.publicId ? { ...openApp, section: "Tools" } : null);
  const [accessPendingAppId, setAccessPendingAppId] = useState<string | null>(null);
  const [audienceKind, setAudienceKind] = useState<GatewayAppAudience["kind"]>("private");
  const [groupEditor, setGroupEditor] = useState<GroupEditorState | null>(null);
  const groupsQuery = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayGroupsAtom(workspace.publicId),
  );
  const [activatingAppId, setActivatingAppId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<UninstallTarget | null>(null);
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const reload = query.refresh;
  const groupRefs = groupsQuery.data?.groups ?? [];
  const groupMembers = groupsQuery.data?.members ?? [];
  const groupsState =
    groupsQuery.data !== null ? "ready" : groupsQuery.error !== null ? "error" : "loading";
  // The groups view's `canManage` is true for owners and admins, who see every group.
  const seesAllGroups = groupsQuery.data?.canManage ?? false;

  const reportAudienceFailure = (entry: GatewayResourceApp, message: string) => {
    toastManager.add({
      type: "error",
      title: `Could not update access for ${entry.app.name}`,
      description: message,
    });
  };

  /** Saves `audience` over `revision`; on failure returns why, after asking for fresh data if stale. */
  const saveAudience = async (
    entry: GatewayResourceApp,
    audience: GatewayAppAudience,
    revision: string,
  ): Promise<GatewayAppAudienceSaveFailure | null> => {
    const result = await gatewayClient.updateAppAccess(workspace.publicId, entry.app.id, {
      audience,
      revision,
    });
    if (!result.ok) {
      const failure = describeAudienceSaveFailure(result.error);
      if (failure.refresh) reload();
      return failure;
    }

    const updatedAccess = result.data;
    setAccessOverrides((prev) =>
      new Map(prev).set(entry.app.id, { fromRevision: revision, access: updatedAccess }),
    );
    reload();
    toastManager.add({
      type: "success",
      title: `Updated ${entry.app.name} access`,
      description: describeAppAudience(updatedAccess.audience, groupRefs, {
        creatorUserId: updatedAccess.creator,
        currentUserId,
        members: groupMembers,
      }),
    });
    return null;
  };

  /** Rebuilds a refused group draft from access and groups read directly from the gateway. */
  const recoverGroupDraft = async (
    entry: GatewayResourceApp,
    editor: GroupEditorState,
    failure: GatewayAppAudienceSaveFailure,
  ): Promise<string> => {
    const [accessResult, groupsResult] = await Promise.all([
      gatewayClient.getAppAccess(workspace.publicId, entry.app.id),
      gatewayClient.listGroups(workspace.publicId),
    ]);
    if (!accessResult.ok || !groupsResult.ok) return failure.message;
    const rebuilt = rebuildGroupEditor(editor, accessResult.data, groupsResult.data);
    const message = rebuilt.message ?? failure.message;
    setGroupEditor((current) =>
      current?.appId === entry.app.id ? { ...rebuilt.editor, error: message } : current,
    );
    return message;
  };

  const handleSaveAccess = async (entry: GatewayResourceApp) => {
    const editor = groupEditor;
    if (editor?.appId !== entry.app.id) return;
    if (!entry.access.canManage || accessPendingAppId !== null) return;
    const built = buildAppAudience(audienceKind, editor.selected);
    if (!built.ok) {
      setGroupEditor({ ...editor, error: built.message });
      return;
    }
    setAccessPendingAppId(entry.app.id);
    setActionError(null);
    setGroupEditor({ ...editor, error: null });
    const failure = await saveAudience(entry, built.audience, editor.baseRevision);
    if (failure === null) {
      setAccessPendingAppId(null);
      setGroupEditor((current) => (current?.appId === entry.app.id ? null : current));
      return;
    }
    // Keep the editor disabled until the draft is rebuilt, so no toggle is lost to the rebuild.
    const message = failure.refresh
      ? await recoverGroupDraft(entry, editor, failure)
      : failure.message;
    setAccessPendingAppId(null);
    setGroupEditor((current) =>
      current?.appId === entry.app.id ? { ...current, error: message } : current,
    );
    reportAudienceFailure(entry, message);
  };

  const handleActivateApp = async (entry: GatewayResourceApp, version: string) => {
    if (!entry.access.canManage || activatingAppId !== null) return;
    setActivatingAppId(entry.app.id);
    setActionError(null);
    const result = await gatewayClient.activateApp(workspace.publicId, entry.app.id, {
      version,
      expectedVersion: entry.app.hostDeployment ?? entry.app.activeVersion,
    });
    setActivatingAppId(null);
    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setActionError(message);
      toastManager.add({
        type: "error",
        title: `Could not activate ${entry.app.name}`,
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: `Activated ${entry.app.name}`,
    });
    reload();
  };

  const handleConfirmUninstall = async () => {
    if (!uninstallTarget || uninstalling) return;
    setUninstalling(true);
    setUninstallError(null);
    const result = await gatewayClient.removeApp(workspace.publicId, uninstallTarget.appId);
    setUninstalling(false);
    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setUninstallError(message);
      toastManager.add({
        type: "error",
        title: "Could not uninstall app",
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: `Uninstalled ${uninstallTarget.name}`,
    });
    setDetail(null);
    setUninstallTarget(null);
    setUninstallError(null);
    reload();
  };

  if (query.loading) {
    return (
      <SettingsSection title="Apps">
        <ToolsLoading label="Loading workspace apps" />
      </SettingsSection>
    );
  }

  if (query.error !== null) {
    return (
      <GatewayErrorState
        title="Apps"
        error={query.error}
        onRetry={reload}
        unauthenticatedNoun="workspace apps"
      />
    );
  }

  if (query.data === null) return null;
  const { catalog } = query.data;
  const catalogIcons = catalogIconsByPackage(catalog);
  const descriptions = new Map(catalog.map((item) => [item.package, item.description.trim()]));
  const resources = {
    ...query.data.resources,
    apps: query.data.resources.apps.map((item) => {
      const override = accessOverrides.get(item.app.id);
      return override?.fromRevision === item.access.revision
        ? { ...item, access: override.access }
        : item;
    }),
  };

  const sections = groupGatewayApps(resources.apps, currentUserId);
  const addApp = (
    <AddAppMenu
      onScratch={() => setCreating(true)}
      onMcpServer={() => setImportMcpOpen(true)}
      onCatalog={() => setCatalogOpen(true)}
    />
  );
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 sm:px-4">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={query.refreshing ? "Refreshing apps" : "Refresh apps"}
                disabled={query.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={query.refreshing} />
          </TooltipTrigger>
          <TooltipPopup side="top">Refresh apps</TooltipPopup>
        </Tooltip>
        {addApp}
      </div>

      {actionError ? (
        <p role="alert" className="px-3 text-xs text-destructive sm:px-4">
          {actionError}
        </p>
      ) : null}

      {sections.length === 0 ? (
        <SettingsSection title="Apps">
          <SettingsRow
            title="No apps yet"
            description={
              catalog.length > 0
                ? `${catalog.length} catalog apps are available for ${workspace.name}.`
                : `Hosted apps installed in ${workspace.name} appear here.`
            }
            control={addApp}
          />
        </SettingsSection>
      ) : (
        sections.map(({ title, entries }) => (
          <SettingsSection key={title} title={title}>
            <GatewayTable kind="apps">
              {entries.map((entry) => {
                const builtIn = isBuiltInFideApp(entry.app);
                const issue = appIssue(entry, resources.accounts);
                const audienceContext = {
                  creatorUserId: entry.access.creator,
                  currentUserId,
                  members: groupMembers,
                };
                const audienceText = describeAppAudience(
                  entry.access.audience,
                  groupRefs,
                  audienceContext,
                );
                const editableAudience = entry.access.canManage;
                const editor =
                  editableAudience && groupEditor?.appId === entry.app.id ? groupEditor : null;
                const source =
                  (entry.app.copiedFrom && descriptions.get(entry.app.copiedFrom.name)) ||
                  describeAppSource(entry.app);
                const creatorName =
                  entry.access.creator && entry.access.creator !== currentUserId
                    ? resolveAppCreatorName(entry.access.creator, groupMembers)
                    : null;
                const linked = appAccounts(entry, resources.accounts);
                const description = [
                  entry.access.audience.kind === "groups" ? audienceText : null,
                  creatorName ? `Added by ${creatorName}` : null,
                  source,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const isUpdatingAccess = accessPendingAppId === entry.app.id;
                const editorReview =
                  editor !== null && groupsQuery.data !== null
                    ? reviewGroupEditor(editor, groupsQuery.data)
                    : null;
                const accessLossWarning =
                  editor !== null && groupsQuery.data !== null
                    ? describeGroupAccessLossWarning({
                        selectedGroupIds: editor.selected,
                        groups: groupsQuery.data.groups,
                        members: groupsQuery.data.members,
                        creatorUserId: entry.access.creator,
                        currentUserId,
                        baseAudience: editor.baseAudience,
                        baseCanUse: entry.access.canUse,
                      })
                    : null;
                const isActivating = activatingAppId === entry.app.id;
                const manageAccess = () => {
                  setAudienceKind(entry.access.audience.kind);
                  setGroupEditor(
                    startGroupEditor(
                      entry.app.id,
                      entry.access,
                      audienceGroupIds(entry.access.audience),
                    ),
                  );
                };
                const uninstall = () => {
                  setUninstallError(null);
                  setUninstallTarget({ appId: entry.app.id, name: entry.app.name });
                };
                return (
                  <div
                    key={entry.app.id}
                    className={`${gatewayRow} relative isolate hover:bg-accent/50`}
                  >
                    <button
                      type="button"
                      aria-label={`Open ${entry.app.name}`}
                      className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() =>
                        setDetail({
                          id: entry.app.id,
                          workspace: workspace.publicId,
                          section: "Overview",
                        })
                      }
                    />
                    <div className="flex min-w-0 items-center gap-2">
                      <GatewayAppIcon source={resolveAppIcon(entry.app, catalogIcons)} size="sm" />
                      <AppText text={entry.app.name} className="truncate text-sm font-medium" />
                      {builtIn && (
                        <Badge variant="outline" size="sm">
                          Built-in
                        </Badge>
                      )}
                      {issue && (
                        <Badge variant="warning" size="sm" className="shrink-0">
                          {issue}
                        </Badge>
                      )}
                    </div>
                    <div className="min-w-0 @max-[42rem]/gateway:row-start-2">
                      {description && (
                        <AppText
                          text={description}
                          className="block truncate text-xs text-muted-foreground"
                        />
                      )}
                      {editableAudience && !entry.access.canUse && (
                        <p className="text-xs text-muted-foreground">Can manage, can’t use</p>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground @max-[42rem]/gateway:row-start-3">
                      {linked === null ? (
                        <span className="@max-[42rem]/gateway:hidden">Not needed</span>
                      ) : (
                        linked !== "hidden" && (
                          <AppAccountCount
                            {...linked}
                            onOpen={() =>
                              setDetail({
                                id: entry.app.id,
                                workspace: workspace.publicId,
                                section: "Accounts",
                              })
                            }
                          />
                        )
                      )}
                    </div>
                    <ChevronRightIcon
                      aria-hidden
                      className="pointer-events-none size-4 text-muted-foreground @max-[42rem]/gateway:col-start-2 @max-[42rem]/gateway:row-start-1 @max-[42rem]/gateway:row-span-3"
                    />
                    {detail?.id === entry.app.id && detail.workspace === workspace.publicId && (
                      <GatewayAppDialog
                        key={JSON.stringify([
                          workspace.publicId,
                          entry.app.id,
                          entry.app.hostDeployment ?? entry.app.activeVersion,
                        ])}
                        workspace={workspace}
                        entry={entry}
                        accounts={resources.accounts}
                        apps={resources.apps}
                        catalogIcons={catalogIcons}
                        initialSection={detail.section}
                        onSwitch={(id, section) =>
                          setDetail({ id, section, workspace: workspace.publicId })
                        }
                        description={source}
                        audience={audienceText}
                        accountEditor={
                          editableAudience &&
                          (entry.appLinks.length > 0 ||
                            listAppAccountRequirements(entry.app).some(
                              (req) => req.scope === "app",
                            )) ? (
                            <BoundAccounts
                              scope="app"
                              workspacePublicId={workspace.publicId}
                              entry={entry}
                              onChanged={reload}
                            />
                          ) : null
                        }
                        personalEditor={
                          entry.access.canUse &&
                          listAppAccountRequirements(entry.app).some(
                            (req) => req.scope === "user",
                          ) ? (
                            <BoundAccounts
                              scope="user"
                              workspacePublicId={workspace.publicId}
                              entry={entry}
                              onChanged={reload}
                            />
                          ) : null
                        }
                        onClose={() => setDetail(null)}
                        onAccess={manageAccess}
                        onRemove={uninstall}
                        onActivate={(version) => void handleActivateApp(entry, version)}
                        activating={isActivating}
                        refresh={reload}
                      />
                    )}
                    {editor && (
                      <Dialog
                        open
                        onOpenChange={(open) => {
                          if (!open && !isUpdatingAccess) setGroupEditor(null);
                        }}
                      >
                        <DialogPopup className="max-w-md" showCloseButton={!isUpdatingAccess}>
                          <DialogHeader>
                            <DialogTitle>Manage access to {entry.app.name}</DialogTitle>
                            <DialogDescription>
                              Choose who in {workspace.name} can add this app to their own workspace
                              servers. To assign projects, select a workspace server under MCP
                              servers and open Projects.
                            </DialogDescription>
                          </DialogHeader>
                          <DialogPanel>
                            <Select
                              value={audienceKind}
                              disabled={isUpdatingAccess}
                              onValueChange={(value) => {
                                const kind =
                                  typeof value === "string" ? parseAudienceKind(value) : null;
                                if (kind) {
                                  setAudienceKind(kind);
                                  setGroupEditor({ ...editor, error: null });
                                }
                              }}
                            >
                              <SelectTrigger aria-label="Who can use this app">
                                <SelectValue>
                                  {audienceKindLabel(audienceKind, audienceContext)}
                                </SelectValue>
                              </SelectTrigger>
                              <SelectPopup>
                                {GATEWAY_APP_AUDIENCE_OPTIONS.map(({ kind }) => (
                                  <SelectItem key={kind} value={kind}>
                                    {audienceKindLabel(kind, audienceContext)}
                                  </SelectItem>
                                ))}
                              </SelectPopup>
                            </Select>
                            {audienceKind === "groups" ? (
                              <AppGroupsEditor
                                groups={groupRefs}
                                groupsState={groupsState}
                                seesAllGroups={seesAllGroups}
                                selected={editor.selected}
                                review={editorReview ?? { unavailable: [], hidden: [] }}
                                accessLossWarning={accessLossWarning}
                                error={editor.error}
                                saving={isUpdatingAccess}
                                unchanged={
                                  editor.baseAudience.kind === "groups" &&
                                  sameGroupSelection(editor.selected, editor.baseAudience.groups)
                                }
                                onToggle={(groupId, checked) =>
                                  setGroupEditor({
                                    ...editor,
                                    selected: toggleGroupSelection(
                                      editor.selected,
                                      groupId,
                                      checked,
                                    ),
                                    error: null,
                                  })
                                }
                                onRemoveUnavailable={() => {
                                  const unavailable = new Set(editorReview?.unavailable ?? []);
                                  setGroupEditor({
                                    ...editor,
                                    selected: editor.selected.filter((id) => !unavailable.has(id)),
                                    error: null,
                                  });
                                }}
                                onSave={() => void handleSaveAccess(entry)}
                                onCancel={() => setGroupEditor(null)}
                              />
                            ) : (
                              editor.error && (
                                <p role="alert" className="mt-3 text-xs text-destructive">
                                  {editor.error}
                                </p>
                              )
                            )}
                          </DialogPanel>
                          {audienceKind !== "groups" && (
                            <DialogFooter>
                              <DialogClose
                                render={<Button variant="outline" disabled={isUpdatingAccess} />}
                              >
                                Cancel
                              </DialogClose>
                              <Button
                                disabled={
                                  isUpdatingAccess || audienceKind === editor.baseAudience.kind
                                }
                                onClick={() => void handleSaveAccess(entry)}
                              >
                                {isUpdatingAccess ? "Saving…" : "Save changes"}
                              </Button>
                            </DialogFooter>
                          )}
                        </DialogPopup>
                      </Dialog>
                    )}
                  </div>
                );
              })}
            </GatewayTable>
          </SettingsSection>
        ))
      )}
      {creating && (
        <CreateAppDialog workspace={workspace} close={() => setCreating(false)} refresh={reload} />
      )}
      {catalogOpen && (
        <AppCatalogDialog
          workspacePublicId={workspace.publicId}
          catalog={catalog}
          onClose={() => setCatalogOpen(false)}
          onInstalled={reload}
        />
      )}

      {importMcpOpen && (
        <ImportMcpDialog
          workspace={workspace}
          onClose={() => setImportMcpOpen(false)}
          onImported={(app) => {
            reload();
            setDetail({ id: app.id, workspace: workspace.publicId, section: "Tools" });
          }}
        />
      )}

      <AlertDialog
        open={uninstallTarget !== null}
        onOpenChange={(open) => {
          if (!open && !uninstalling) {
            setUninstallTarget(null);
            setUninstallError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Uninstall {uninstallTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes {uninstallTarget?.name} from {workspace.name}. Any workspace servers
              using this app will stop working until it is reinstalled.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {uninstallError ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {uninstallError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={uninstalling} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={uninstalling}
              onClick={() => void handleConfirmUninstall()}
            >
              {uninstalling ? "Uninstalling…" : "Uninstall"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
