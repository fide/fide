import { Var, useMessages, msg, mSource, useGT, T } from "gt-react";
import { useGatewayAtoms } from "./gatewayQueries";
import type { FideWorkspace } from "../workspaceApi";
import { useFideCloud } from "../FideCloudProvider";

import { GlobeIcon, KeyRoundIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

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
import { Input } from "~/components/ui/input";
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
  deriveAppStatus,
  describeAppAudience,
  describeAudienceSaveFailure,
  describeAppSource,
  describeGroupAccessLossWarning,
  filterCatalogEntries,
  formatGatewayErrorSummary,
  listAppAccountRequirements,
  GATEWAY_APP_AUDIENCE_OPTIONS,
  parseAudienceKind,
  rebuildGroupEditor,
  resolveAppCreatorName,
  reviewGroupEditor,
  sameGroupSelection,
  sortGatewayApps,
  startGroupEditor,
  summarizeBoundAccounts,
  toggleGroupSelection,
  validateMcpImportInput,
  type GatewayAppAudienceSaveFailure,
  type GatewayAppStatus,
  type GroupEditorState,
  type GroupSelectionReview,
} from "./gatewayApps.logic";
import { GatewayAppIcon } from "./GatewayAppIcon";
import {
  catalogIconsByPackage,
  resolveAppIcon,
  resolveCatalogEntryIcon,
} from "./gatewayAppIcon.logic";
import { gatewayClient } from "./gatewayClient";
import { useGatewayQuery } from "./gatewayQueries";
import type {
  GatewayAppAccess,
  GatewayAppAccountLink,
  GatewayAppAccountRequirement,
  GatewayAppAudience,
  GatewayCatalogEntry,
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

function appStatusBadgeVariant(status: GatewayAppStatus): "success" | "warning" | "outline" {
  switch (status.tone) {
    case "success":
      return "success";
    case "warning":
      return "warning";
    case "neutral":
      return "outline";
  }
}

function signInStateDisplay(
  signIn: GatewayLinkedAccountSignIn,
  resolve: typeof mSource = mSource,
): {
  readonly label: string;
  readonly variant: "success" | "warning" | "outline";
} {
  switch (signIn.state) {
    case "saved":
      return { label: resolve(msg("Saved")), variant: "success" };
    case "reconnect":
      return { label: resolve(msg("Reconnect needed")), variant: "warning" };
    case "unavailable":
      return { label: resolve(msg("Unavailable")), variant: "outline" };
  }
}

async function loadAppBoundAccounts(
  workspacePublicId: string,
  entry: GatewayResourceApp,
  signal: AbortSignal,
): Promise<BoundAccountsLoadState | null> {
  const appReqs = listAppAccountRequirements(entry.app).filter((req) => req.scope === "app");
  const [linksResult, requirementResults] = await Promise.all([
    gatewayClient.listAppAccountLinks(workspacePublicId, entry.app.id, "app", { signal }),
    Promise.all(
      appReqs.map(async (req) => {
        const res = await gatewayClient.getAppAccountRequirement(
          workspacePublicId,
          entry.app.id,
          "app",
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
    if (res.ok) {
      requirementsByName.set(reqName, res.data);
    }
  }

  return {
    loading: false,
    links: linksResult.data,
    requirementsByName,
    error: null,
  };
}

function BoundAccountsDialogContent({
  workspacePublicId,
  entry,
  onChanged,
}: {
  readonly workspacePublicId: string;
  readonly entry: GatewayResourceApp;
  readonly onChanged: () => void;
}) {
  const m = useMessages();
  const gt = useGT();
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
    void loadAppBoundAccounts(workspacePublicId, entry, controller.signal).then((next) => {
      if (next !== null) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [workspacePublicId, entry, reloadToken]);

  const handleLinkAccount = async (requirement: string, accountId: string) => {
    if (!accountId || mutationKey !== null) return;
    setMutationKey(`link:${requirement}:${accountId}`);
    setMutationError(null);
    const result = await gatewayClient.linkAppAccount(
      workspacePublicId,
      entry.app.id,
      "app",
      requirement,
      accountId,
    );
    setMutationKey(null);
    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setMutationError(message);
      toastManager.add({
        type: "error",
        title: gt`Could not bind account`,
        description: message,
      });
      return;
    }
    setManySelections((prev) => ({ ...prev, [requirement]: "" }));
    toastManager.add({
      type: "success",
      title: gt`Bound ${{ value1: result.data.account.label || "account" }} to ${{ value2: entry.app.name }}`,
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
      "app",
      requirement,
      accountId,
    );
    setMutationKey(null);
    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setMutationError(message);
      toastManager.add({
        type: "error",
        title: gt`Could not unlink account`,
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Unlinked ${{ label }} from ${{ value2: entry.app.name }}`,
    });
    reloadBoundAccounts();
    onChanged();
  };

  const appReqs = listAppAccountRequirements(entry.app).filter((req) => req.scope === "app");
  const declaredReqNames = new Set(appReqs.map((req) => req.requirement));
  const extraLinks = state.links.filter((link) => !declaredReqNames.has(link.requirement));

  return (
    <DialogPopup className="max-w-lg">
      <DialogHeader>
        <DialogTitle>
          <T>
            Bound accounts · <Var>{entry.app.name}</Var>
          </T>
        </DialogTitle>
        <DialogDescription>
          <T>Shared app-level accounts used by everyone who runs this app in the workspace.</T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        {mutationError ? (
          <p role="alert" className="text-xs text-destructive">
            {mutationError}
          </p>
        ) : null}

        {state.loading ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading bound accounts…</T>
          </p>
        ) : state.error ? (
          <div className="space-y-2">
            <p role="alert" className="text-xs text-destructive">
              {state.error}
            </p>
            <Button size="sm" variant="outline" onClick={reloadBoundAccounts}>
              <T>Retry</T>
            </Button>
          </div>
        ) : appReqs.length === 0 && extraLinks.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>This app does not declare any shared app-level account requirements.</T>
          </p>
        ) : (
          <div className="space-y-4">
            {appReqs.map((req) => {
              const detail = state.requirementsByName.get(req.requirement);
              const reqLinks = state.links.filter((link) => link.requirement === req.requirement);
              const eligibleAccounts = detail?.accounts ?? [];
              const unlinkedEligible = eligibleAccounts.filter((item) => !item.linked);
              const currentSingleLink = reqLinks[0] ?? null;
              const busy = mutationKey !== null;

              return (
                <div
                  key={req.requirement}
                  className="space-y-2.5 rounded-lg border border-border p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">{req.requirement}</span>
                      <Badge variant="outline" size="sm">
                        {req.providerName}
                      </Badge>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {req.cardinality === "many" ? gt`Multiple accounts` : gt`Single account`}
                    </span>
                  </div>

                  {reqLinks.length > 0 ? (
                    <div className="space-y-1.5">
                      {reqLinks.map((link) => {
                        const signIn = signInStateDisplay(link.signIn, m);
                        const label = link.account.label || req.providerName;
                        const unlinkingThis =
                          mutationKey === `unlink:${req.requirement}:${link.account.id}`;
                        return (
                          <div
                            key={link.account.id}
                            className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5"
                          >
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-foreground">
                                {label}
                              </span>
                              <Badge variant={signIn.variant} size="sm">
                                {signIn.label}
                              </Badge>
                            </div>
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              disabled={busy}
                              onClick={() =>
                                void handleUnlinkAccount(req.requirement, link.account.id, label)
                              }
                            >
                              {unlinkingThis ? gt`Unlinking…` : gt`Unlink`}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      <T>No account bound yet.</T>
                    </p>
                  )}

                  {req.cardinality === "one" ? (
                    eligibleAccounts.length > 0 ? (
                      <div className="space-y-1">
                        <Label htmlFor={`bind-single-${req.requirement}`}>
                          {currentSingleLink
                            ? gt`Switch bound account`
                            : gt`Bind workspace account`}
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
                          <SelectTrigger id={`bind-single-${req.requirement}`} size="sm">
                            <SelectValue
                              placeholder={gt`Choose a ${{ value1: req.providerName }} account`}
                            >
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
                        <T>
                          No eligible <Var>{req.providerName}</Var> accounts available. Connect one
                          in the Accounts tab first.
                        </T>
                      </p>
                    )
                  ) : unlinkedEligible.length > 0 ? (
                    <div className="flex items-end gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <Label htmlFor={`bind-many-${req.requirement}`}>
                          <T>Add workspace account</T>
                        </Label>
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
                          <SelectTrigger id={`bind-many-${req.requirement}`} size="sm">
                            <SelectValue
                              placeholder={gt`Choose a ${{ value1: req.providerName }} account`}
                            />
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
                        <T>Link</T>
                      </Button>
                    </div>
                  ) : eligibleAccounts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      <T>
                        No eligible <Var>{req.providerName}</Var> accounts available. Connect one in
                        the Accounts tab first.
                      </T>
                    </p>
                  ) : null}
                </div>
              );
            })}

            {extraLinks.length > 0 ? (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Other bound accounts</T>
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
                      <span className="truncate text-xs text-foreground">
                        {label} · {link.requirement}
                      </span>
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={mutationKey !== null}
                        onClick={() =>
                          void handleUnlinkAccount(link.requirement, link.account.id, label)
                        }
                      >
                        {unlinkingThis ? gt`Unlinking…` : gt`Unlink`}
                      </Button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        )}
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button size="sm" variant="outline" />}>
          <T>Done</T>
        </DialogClose>
      </DialogFooter>
    </DialogPopup>
  );
}

function BoundAccountsDialog({
  open,
  onOpenChange,
  workspacePublicId,
  entry,
  onChanged,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly entry: GatewayResourceApp | null;
  readonly onChanged: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && entry ? (
        <BoundAccountsDialogContent
          key={entry.app.id}
          workspacePublicId={workspacePublicId}
          entry={entry}
          onChanged={onChanged}
        />
      ) : null}
    </Dialog>
  );
}

function InstallCatalogDialog({
  open,
  onOpenChange,
  workspacePublicId,
  catalog,
  onInstalled,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly catalog: readonly GatewayCatalogEntry[];
  readonly onInstalled: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<GatewayCatalogEntry | null>(null);
  const [appName, setAppName] = useState("");
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setSearch("");
    setSelected(null);
    setAppName("");
    setInstalling(false);
    setError(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !installing) reset();
    if (!installing) onOpenChange(nextOpen);
  };

  const filtered = filterCatalogEntries(catalog, search);

  const handleInstall = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || installing) return;
    const trimmedName = appName.trim();
    if (!trimmedName) {
      setError(gt`Enter a name for this app.`);
      return;
    }
    setInstalling(true);
    setError(null);
    const result = await gatewayClient.installCatalogApp(workspacePublicId, {
      entry: selected.id,
      name: trimmedName,
    });
    setInstalling(false);
    if (!result.ok) {
      setError(formatGatewayErrorSummary(result.error));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Installed ${{ value1: result.data.name }}`,
    });
    reset();
    onOpenChange(false);
    onInstalled();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {selected ? gt`Install ${{ value1: selected.name }}` : gt`Install app from catalog`}
          </DialogTitle>
          <DialogDescription>
            {selected
              ? gt`Choose a unique workspace name for this app. You can connect accounts after installing.`
              : gt`Search hosted integrations available for your workspace.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          {!selected ? (
            <div className="space-y-3">
              <Input
                size="sm"
                type="search"
                placeholder={gt`Search catalog apps…`}
                aria-label={gt`Search catalog apps`}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />

              {catalog.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No catalog apps are available from the gateway right now.</T>
                </p>
              ) : filtered.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No catalog apps match &ldquo;</T>
                  {search.trim()}
                  <T>&rdquo;.</T>
                </p>
              ) : (
                <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {filtered.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
                    >
                      <GatewayAppIcon source={resolveCatalogEntryIcon(entry)} />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {entry.name}
                          </span>
                          {entry.category ? (
                            <Badge variant="outline" size="sm">
                              {entry.category}
                            </Badge>
                          ) : null}
                          {entry.auth.map((auth) => (
                            <Badge key={auth.method} variant="outline" size="sm">
                              {auth.kind === "oauth2" ? gt`OAuth` : auth.label || gt`API key`}
                            </Badge>
                          ))}
                        </div>
                        {entry.description ? (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {entry.description}
                          </p>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setSelected(entry);
                          setAppName(entry.name);
                          setError(null);
                        }}
                      >
                        <T>Install</T>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <form
              id="gateway-catalog-install-form"
              className="space-y-3"
              onSubmit={(event) => void handleInstall(event)}
            >
              {selected.description ? (
                <p className="text-xs text-muted-foreground">{selected.description}</p>
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor="gateway-catalog-app-name">
                  <T>App name</T>
                </Label>
                <Input
                  id="gateway-catalog-app-name"
                  size="sm"
                  required
                  value={appName}
                  onChange={(event) => setAppName(event.target.value)}
                />
              </div>
            </form>
          )}
        </DialogPanel>

        <DialogFooter>
          {selected ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={installing}
              onClick={() => {
                setSelected(null);
                setError(null);
              }}
            >
              <T>Back</T>
            </Button>
          ) : null}
          <DialogClose render={<Button size="sm" variant="outline" disabled={installing} />}>
            <T>Cancel</T>
          </DialogClose>
          {selected ? (
            <Button
              size="sm"
              type="submit"
              form="gateway-catalog-install-form"
              disabled={installing || appName.trim().length === 0}
            >
              {installing ? gt`Installing…` : gt`Install app`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ImportMcpDialog({
  open,
  onOpenChange,
  workspacePublicId,
  onImported,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly onImported: () => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setName("");
    setUrl("");
    setSubmitting(false);
    setError(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !submitting) reset();
    if (!submitting) onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const validated = validateMcpImportInput({ name, url }, m);
    if (!validated.ok) {
      setError(validated.message);
      return;
    }
    setSubmitting(true);
    setError(null);
    const result = await gatewayClient.importMcpApp(workspacePublicId, {
      name: validated.name,
      url: validated.url,
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(formatGatewayErrorSummary(result.error));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Added ${{ value1: result.data.name }}`,
    });
    reset();
    onOpenChange(false);
    onImported();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Add remote MCP server</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Import a remote MCP server by URL as a workspace app. Servers that use OAuth or no
              sign-in can be added directly.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <form
            id="gateway-import-mcp-form"
            className="space-y-3"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <div className="space-y-1.5">
              <Label htmlFor="gateway-mcp-name">
                <T>App name</T>
              </Label>
              <Input
                id="gateway-mcp-name"
                size="sm"
                required
                placeholder={gt`Linear MCP`}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (error) setError(null);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gateway-mcp-url">
                <T>Server URL</T>
              </Label>
              <Input
                id="gateway-mcp-url"
                size="sm"
                type="url"
                required
                placeholder="https://mcp.example.com/mcp"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  if (error) setError(null);
                }}
              />
            </div>
          </form>
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button size="sm" variant="outline" disabled={submitting} />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            size="sm"
            type="submit"
            form="gateway-import-mcp-form"
            disabled={submitting || name.trim().length === 0 || url.trim().length === 0}
          >
            <GlobeIcon className="size-3.5" aria-hidden />
            {submitting ? gt`Adding…` : gt`Add MCP server`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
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
  const gt = useGT();
  const unavailable = review.unavailable.length;
  const hidden = review.hidden.length;
  return (
    <div className="mt-3 space-y-2">
      {groupsState === "loading" ? (
        <p className="text-xs text-muted-foreground">
          <T>Loading groups…</T>
        </p>
      ) : groupsState === "error" ? (
        <p role="alert" className="text-xs text-destructive">
          <T>Could not load groups. Refresh apps and try again.</T>
        </p>
      ) : groups.length === 0 ? (
        seesAllGroups ? (
          <p className="text-xs text-muted-foreground">
            <T>This workspace has no groups yet.</T>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>Ask a workspace owner or admin to add you to a group.</T>
          </p>
        )
      ) : (
        <fieldset className="min-w-0 space-y-1" disabled={saving}>
          <legend className="sr-only">
            <T>Groups that can use this app</T>
          </legend>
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
              ? gt`1 selected group no longer exists or you are no longer in it.`
              : gt`${{ unavailable }} selected groups no longer exist or you are no longer in them.`}
          </p>
          <Button size="xs" variant="outline" disabled={saving} onClick={onRemoveUnavailable}>
            <T>Remove from selection</T>
          </Button>
        </div>
      ) : null}
      {groupsState === "ready" && hidden > 0 ? (
        <p className="text-xs text-muted-foreground">
          {hidden === 1
            ? gt`This app is also shared with 1 group you are not in, `
            : gt`This app is also shared with ${{ hidden }} groups you are not in, `}
          <T>so only a workspace owner or admin can change its groups.</T>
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
            {saving ? gt`Saving…` : gt`Save groups`}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost-muted" disabled={saving} onClick={onCancel}>
          {hidden === 0 ? gt`Cancel` : gt`Close`}
        </Button>
      </div>
    </div>
  );
}

export function GatewayAppsTab({ workspace }: { readonly workspace: FideWorkspace }) {
  const m = useMessages();
  const gt = useGT();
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
  const [importMcpOpen, setImportMcpOpen] = useState(false);
  const [boundAccountsAppId, setBoundAccountsAppId] = useState<string | null>(null);
  const [accessPendingAppId, setAccessPendingAppId] = useState<string | null>(null);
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
      title: gt`Could not update access for ${{ value1: entry.app.name }}`,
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
      const failure = describeAudienceSaveFailure(result.error, m);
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
      title: gt`Updated ${{ value1: entry.app.name }} access`,
      description: describeAppAudience(
        updatedAccess.audience,
        groupRefs,
        {
          creatorUserId: updatedAccess.creator,
          currentUserId,
          members: groupMembers,
        },
        m,
      ),
    });
    return null;
  };

  const handleAudienceChange = async (entry: GatewayResourceApp, nextValue: string) => {
    const kind = parseAudienceKind(nextValue);
    if (kind === null || kind === entry.access.audience.kind) return;
    // Replacing the editor mid-save would leave the pending save's recovery nothing to rebuild.
    if (!entry.access.canManage || accessPendingAppId !== null) return;
    if (kind === "groups") {
      setGroupEditor(startGroupEditor(entry.app.id, entry.access, []));
      return;
    }
    setGroupEditor(null);
    const built = buildAppAudience(kind, [], m);
    if (!built.ok) return;
    setAccessPendingAppId(entry.app.id);
    setActionError(null);
    const failure = await saveAudience(entry, built.audience, entry.access.revision);
    setAccessPendingAppId(null);
    if (failure !== null) {
      setActionError(failure.message);
      reportAudienceFailure(entry, failure.message);
    }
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

  const handleSaveGroups = async (entry: GatewayResourceApp) => {
    const editor = groupEditor;
    if (editor?.appId !== entry.app.id) return;
    if (!entry.access.canManage || accessPendingAppId !== null) return;
    const built = buildAppAudience("groups", editor.selected, m);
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
      expectedVersion: entry.app.activeVersion,
    });
    setActivatingAppId(null);
    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setActionError(message);
      toastManager.add({
        type: "error",
        title: gt`Could not activate ${{ value1: entry.app.name }}`,
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Activated ${{ value1: entry.app.name }}`,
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
        title: gt`Could not uninstall app`,
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Uninstalled ${{ value1: uninstallTarget.name }}`,
    });
    setUninstallTarget(null);
    setUninstallError(null);
    reload();
  };

  if (query.loading) {
    return (
      <SettingsSection title={gt`Apps`}>
        <SettingsRow title={gt`Loading workspace apps…`} />
      </SettingsSection>
    );
  }

  if (query.error !== null) {
    return (
      <GatewayErrorState
        title={gt`Apps`}
        error={query.error}
        onRetry={reload}
        unauthenticatedNoun="workspace apps"
      />
    );
  }

  if (query.data === null) return null;
  const { catalog } = query.data;
  const catalogIcons = catalogIconsByPackage(catalog);
  const resources = {
    ...query.data.resources,
    apps: query.data.resources.apps.map((item) => {
      const override = accessOverrides.get(item.app.id);
      return override?.fromRevision === item.access.revision
        ? { ...item, access: override.access }
        : item;
    }),
  };

  const apps = sortGatewayApps(resources.apps);
  const boundAccountsEntry =
    boundAccountsAppId === null
      ? null
      : (resources.apps.find((item) => item.app.id === boundAccountsAppId) ?? null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 sm:px-4">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={query.refreshing ? gt`Refreshing apps` : gt`Refresh apps`}
                disabled={query.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={query.refreshing} />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <T>Refresh apps</T>
          </TooltipPopup>
        </Tooltip>
        <Button size="sm" variant="outline" onClick={() => setImportMcpOpen(true)}>
          <GlobeIcon className="size-3.5" aria-hidden />
          <T>Add MCP URL</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => setCatalogOpen(true)}>
          <PlusIcon className="size-3.5" aria-hidden />
          <T>Install from catalog</T>
        </Button>
      </div>

      {actionError ? (
        <p role="alert" className="px-3 text-xs text-destructive sm:px-4">
          {actionError}
        </p>
      ) : null}

      {apps.length === 0 ? (
        <SettingsSection title={gt`Apps`}>
          <SettingsRow
            title={gt`No workspace apps installed yet. Install an app from the catalog or add a remote MCP server URL.`}
            description={
              catalog.length > 0
                ? gt`${{ value1: catalog.length }} catalog apps are available for ${{ value2: workspace.name }}.`
                : gt`Hosted apps installed in ${{ value1: workspace.name }} appear here.`
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => setCatalogOpen(true)}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>Install from catalog</T>
                </Button>
                <Button size="sm" variant="outline" onClick={() => setImportMcpOpen(true)}>
                  <GlobeIcon className="size-3.5" aria-hidden />
                  <T>Add MCP URL</T>
                </Button>
              </div>
            }
          />
        </SettingsSection>
      ) : (
        <SettingsSection
          title={gt`Workspace apps`}
          description={gt`Hosted integrations and remote MCP servers in ${{ value1: workspace.name }}.`}
        >
          {apps.map((entry) => {
            const status = deriveAppStatus(entry.app, m);
            const audienceContext = {
              creatorUserId: entry.access.creator,
              currentUserId,
              members: groupMembers,
            };
            const audienceText = describeAppAudience(
              entry.access.audience,
              groupRefs,
              audienceContext,
              m,
            );
            const editableAudience = entry.access.canManage;
            const editor =
              editableAudience && groupEditor?.appId === entry.app.id ? groupEditor : null;
            const source = describeAppSource(entry.app, m);
            const creatorName =
              entry.access.creator && entry.access.creator !== currentUserId
                ? resolveAppCreatorName(entry.access.creator, groupMembers)
                : null;
            const bound = summarizeBoundAccounts(entry);
            const metaParts = [
              source,
              creatorName ? `Added by ${creatorName}` : null,
              bound.summary,
            ].filter((part): part is string => Boolean(part));
            const isUpdatingAccess = accessPendingAppId === entry.app.id;
            const editorReview =
              editor !== null && groupsQuery.data !== null
                ? reviewGroupEditor(editor, groupsQuery.data)
                : null;
            const accessLossWarning =
              editor !== null && groupsQuery.data !== null
                ? describeGroupAccessLossWarning(
                    {
                      selectedGroupIds: editor.selected,
                      groups: groupsQuery.data.groups,
                      members: groupsQuery.data.members,
                      creatorUserId: entry.access.creator,
                      currentUserId,
                      baseAudience: editor.baseAudience,
                      baseCanUse: entry.access.canUse,
                    },
                    m,
                  )
                : null;
            const isActivating = activatingAppId === entry.app.id;

            return (
              <SettingsRow
                key={entry.app.id}
                title={
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <GatewayAppIcon source={resolveAppIcon(entry.app, catalogIcons)} size="sm" />
                    <span>{entry.app.name}</span>
                    <Badge variant={appStatusBadgeVariant(status)} size="sm">
                      {status.label}
                    </Badge>
                    <Badge variant="outline" size="sm">
                      {audienceText}
                    </Badge>
                    {entry.access.canManage && !entry.access.canUse ? (
                      <Badge variant="outline" size="sm">
                        <T>Can manage, can't use</T>
                      </Badge>
                    ) : null}
                  </span>
                }
                description={metaParts.length > 0 ? metaParts.join(" · ") : undefined}
                control={
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {editableAudience ? (
                      <Select
                        value={entry.access.audience.kind}
                        disabled={accessPendingAppId !== null}
                        onValueChange={(value) => {
                          if (typeof value === "string") void handleAudienceChange(entry, value);
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={gt`Access for ${{ value1: entry.app.name }}`}
                          className="w-40"
                        >
                          <SelectValue>
                            {audienceKindLabel(entry.access.audience.kind, audienceContext, m)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {GATEWAY_APP_AUDIENCE_OPTIONS.map((option) => (
                            <SelectItem key={option.kind} value={option.kind}>
                              {audienceKindLabel(option.kind, audienceContext, m)}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    ) : null}

                    {editableAudience && entry.access.audience.kind === "groups" && !editor ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={accessPendingAppId !== null}
                        onClick={() =>
                          setGroupEditor(
                            startGroupEditor(
                              entry.app.id,
                              entry.access,
                              audienceGroupIds(entry.access.audience),
                            ),
                          )
                        }
                      >
                        <T>Edit groups</T>
                      </Button>
                    ) : null}

                    {entry.access.canManage && status.activatableVersion !== null ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isActivating}
                        onClick={() =>
                          void handleActivateApp(entry, status.activatableVersion as string)
                        }
                      >
                        <PlayIcon className="size-3.5" aria-hidden />
                        {isActivating ? gt`Activating…` : gt`Activate`}
                      </Button>
                    ) : null}

                    {entry.access.canManage && bound.hasAppScopeControls ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setBoundAccountsAppId(entry.app.id)}
                      >
                        <KeyRoundIcon className="size-3.5" aria-hidden />
                        <T>Accounts</T>
                      </Button>
                    ) : null}

                    {entry.access.canManage ? (
                      <Button
                        size="sm"
                        variant="ghost-muted"
                        onClick={() => {
                          setUninstallError(null);
                          setUninstallTarget({
                            appId: entry.app.id,
                            name: entry.app.name,
                          });
                        }}
                      >
                        <Trash2Icon className="size-3.5" aria-hidden />
                        <T>Uninstall</T>
                      </Button>
                    ) : null}
                  </div>
                }
              >
                {editor ? (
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
                        selected: toggleGroupSelection(editor.selected, groupId, checked),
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
                    onSave={() => void handleSaveGroups(entry)}
                    onCancel={() => setGroupEditor(null)}
                  />
                ) : null}
              </SettingsRow>
            );
          })}
        </SettingsSection>
      )}

      <BoundAccountsDialog
        open={boundAccountsEntry !== null}
        onOpenChange={(open) => {
          if (!open) setBoundAccountsAppId(null);
        }}
        workspacePublicId={workspace.publicId}
        entry={boundAccountsEntry}
        onChanged={reload}
      />

      <InstallCatalogDialog
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        workspacePublicId={workspace.publicId}
        catalog={catalog}
        onInstalled={reload}
      />

      <ImportMcpDialog
        open={importMcpOpen}
        onOpenChange={setImportMcpOpen}
        workspacePublicId={workspace.publicId}
        onImported={reload}
      />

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
            <AlertDialogTitle>
              <T>
                Uninstall <Var>{uninstallTarget?.name}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes <Var>{uninstallTarget?.name}</Var> from <Var>{workspace.name}</Var>.
                Any MCP connections using this app will stop working until it is reinstalled.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {uninstallError ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {uninstallError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={uninstalling} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={uninstalling}
              onClick={() => void handleConfirmUninstall()}
            >
              {uninstalling ? gt`Uninstalling…` : gt`Uninstall`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
