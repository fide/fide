import type { FideWorkspace } from "@fide-work/auth";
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
  canToggleAppAudience,
  deriveAppStatus,
  describeAppAudience,
  describeAppSource,
  filterCatalogEntries,
  formatGatewayErrorSummary,
  listAppAccountRequirements,
  mergeResourceDirectories,
  parseSimpleAudienceValue,
  sortGatewayApps,
  summarizeBoundAccounts,
  validateMcpImportInput,
  type GatewayAppStatus,
} from "./gatewayApps.logic";
import { gatewayClient, type GatewayError } from "./gatewayClient";
import type {
  GatewayAppAccountLink,
  GatewayAppAccountRequirement,
  GatewayCatalogEntry,
  GatewayLinkedAccountSignIn,
  GatewayResourceApp,
  GatewayResourceDirectory,
} from "./gatewaySchemas";
import { GatewayErrorState, GatewayTabFrame } from "./GatewayTabFrame";

interface AppsLoadState {
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly resources: GatewayResourceDirectory | null;
  readonly catalog: readonly GatewayCatalogEntry[];
  readonly error: GatewayError | null;
}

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

async function loadGatewayApps(
  workspacePublicId: string,
  signal: AbortSignal,
): Promise<AppsLoadState | null> {
  const [availableResult, managedResult, catalogResult] = await Promise.all([
    gatewayClient.listResources(workspacePublicId, { view: "available", signal }),
    gatewayClient.listResources(workspacePublicId, { view: "managed", signal }),
    gatewayClient.listCatalog(workspacePublicId, undefined, { signal }),
  ]);
  if (signal.aborted) return null;

  if (!availableResult.ok) {
    return {
      loading: false,
      refreshing: false,
      resources: null,
      catalog: [],
      error: availableResult.error,
    };
  }

  if (
    !managedResult.ok &&
    (managedResult.error.kind === "unauthenticated" || managedResult.error.kind === "drift")
  ) {
    return {
      loading: false,
      refreshing: false,
      resources: null,
      catalog: [],
      error: managedResult.error,
    };
  }

  if (
    !catalogResult.ok &&
    (catalogResult.error.kind === "unauthenticated" || catalogResult.error.kind === "drift")
  ) {
    return {
      loading: false,
      refreshing: false,
      resources: null,
      catalog: [],
      error: catalogResult.error,
    };
  }

  const resources = managedResult.ok
    ? mergeResourceDirectories(availableResult.data, managedResult.data)
    : availableResult.data;

  return {
    loading: false,
    refreshing: false,
    resources,
    catalog: catalogResult.ok ? catalogResult.data : [],
    error: null,
  };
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

  const appReqs = listAppAccountRequirements(entry.app).filter((req) => req.scope === "app");
  const declaredReqNames = new Set(appReqs.map((req) => req.requirement));
  const extraLinks = state.links.filter((link) => !declaredReqNames.has(link.requirement));

  return (
    <DialogPopup className="max-w-lg">
      <DialogHeader>
        <DialogTitle>Bound accounts · {entry.app.name}</DialogTitle>
        <DialogDescription>
          Shared app-level accounts used by everyone who runs this app in the workspace.
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        {mutationError ? (
          <p role="alert" className="text-xs text-destructive">
            {mutationError}
          </p>
        ) : null}

        {state.loading ? (
          <p className="text-sm text-muted-foreground">Loading bound accounts…</p>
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
          <p className="text-sm text-muted-foreground">
            This app does not declare any shared app-level account requirements.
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
                      {req.cardinality === "many" ? "Multiple accounts" : "Single account"}
                    </span>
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
                        <Label htmlFor={`bind-single-${req.requirement}`}>
                          {currentSingleLink ? "Switch bound account" : "Bind workspace account"}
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
                        No eligible {req.providerName} accounts available. Connect one in the
                        Accounts tab first.
                      </p>
                    )
                  ) : unlinkedEligible.length > 0 ? (
                    <div className="flex items-end gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <Label htmlFor={`bind-many-${req.requirement}`}>
                          Add workspace account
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
                      No eligible {req.providerName} accounts available. Connect one in the Accounts
                      tab first.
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
                        {unlinkingThis ? "Unlinking…" : "Unlink"}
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
        <DialogClose render={<Button size="sm" variant="outline" />}>Done</DialogClose>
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
      setError("Enter a name for this app.");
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
      title: `Installed ${result.data.name}`,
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
            {selected ? `Install ${selected.name}` : "Install app from catalog"}
          </DialogTitle>
          <DialogDescription>
            {selected
              ? "Choose a unique workspace name for this app. You can connect accounts after installing."
              : "Search hosted integrations available for your workspace."}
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
                placeholder="Search catalog apps…"
                aria-label="Search catalog apps"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />

              {catalog.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No catalog apps are available from the gateway right now.
                </p>
              ) : filtered.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No catalog apps match &ldquo;{search.trim()}&rdquo;.
                </p>
              ) : (
                <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {filtered.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
                    >
                      <div className="min-w-0 space-y-1">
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
                              {auth.kind === "oauth2" ? "OAuth" : auth.label || "API key"}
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
                        Install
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
                <Label htmlFor="gateway-catalog-app-name">App name</Label>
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
              Back
            </Button>
          ) : null}
          <DialogClose render={<Button size="sm" variant="outline" disabled={installing} />}>
            Cancel
          </DialogClose>
          {selected ? (
            <Button
              size="sm"
              type="submit"
              form="gateway-catalog-install-form"
              disabled={installing || appName.trim().length === 0}
            >
              {installing ? "Installing…" : "Install app"}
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
    const validated = validateMcpImportInput({ name, url });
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
      title: `Added ${result.data.name}`,
    });
    reset();
    onOpenChange(false);
    onImported();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add remote MCP server</DialogTitle>
          <DialogDescription>
            Import a remote MCP server by URL as a workspace app. Servers that use OAuth or no
            sign-in can be added directly.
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
              <Label htmlFor="gateway-mcp-name">App name</Label>
              <Input
                id="gateway-mcp-name"
                size="sm"
                required
                placeholder="Linear MCP"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (error) setError(null);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gateway-mcp-url">Server URL</Label>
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
            Cancel
          </DialogClose>
          <Button
            size="sm"
            type="submit"
            form="gateway-import-mcp-form"
            disabled={submitting || name.trim().length === 0 || url.trim().length === 0}
          >
            <GlobeIcon className="size-3.5" aria-hidden />
            {submitting ? "Adding…" : "Add MCP server"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function GatewayAppsContent({ workspace }: { readonly workspace: FideWorkspace }) {
  const [state, setState] = useState<AppsLoadState>({
    loading: true,
    refreshing: false,
    resources: null,
    catalog: [],
    error: null,
  });
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [importMcpOpen, setImportMcpOpen] = useState(false);
  const [boundAccountsAppId, setBoundAccountsAppId] = useState<string | null>(null);
  const [accessPendingAppId, setAccessPendingAppId] = useState<string | null>(null);
  const [activatingAppId, setActivatingAppId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<UninstallTarget | null>(null);
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const reload = () => {
    setState((prev) => ({
      ...prev,
      loading: prev.resources === null,
      refreshing: prev.resources !== null,
      error: null,
    }));
    setReloadToken((token) => token + 1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads workspace apps and catalog from the gateway HTTP API
  useEffect(() => {
    if (reloadToken < 0) return;
    const controller = new AbortController();
    void loadGatewayApps(workspace.publicId, controller.signal).then((next) => {
      if (next !== null) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [workspace.publicId, reloadToken]);

  const handleAudienceChange = async (entry: GatewayResourceApp, nextValue: string) => {
    // Guard against silently overwriting group sharing even if called programmatically.
    if (!canToggleAppAudience(entry.access)) return;
    const nextAudience = parseSimpleAudienceValue(nextValue);
    if (!nextAudience || nextAudience.kind === entry.access.audience.kind) return;
    if (accessPendingAppId !== null) return;

    setAccessPendingAppId(entry.app.id);
    setActionError(null);
    const result = await gatewayClient.updateAppAccess(workspace.publicId, entry.app.id, {
      audience: nextAudience,
      revision: entry.access.revision,
    });
    setAccessPendingAppId(null);

    if (!result.ok) {
      const message = formatGatewayErrorSummary(result.error);
      setActionError(message);
      toastManager.add({
        type: "error",
        title: `Could not update access for ${entry.app.name}`,
        description: message,
      });
      if (result.error.kind === "api_error" && result.error.status === 409) {
        reload();
      }
      return;
    }

    const updatedAccess = result.data;
    setState((prev) => {
      if (!prev.resources) return prev;
      return {
        ...prev,
        resources: {
          ...prev.resources,
          apps: prev.resources.apps.map((item) =>
            item.app.id === entry.app.id ? { ...item, access: updatedAccess } : item,
          ),
        },
      };
    });
    toastManager.add({
      type: "success",
      title: `Updated ${entry.app.name} access to ${describeAppAudience(updatedAccess.audience).label}`,
    });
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
    setUninstallTarget(null);
    setUninstallError(null);
    reload();
  };

  if (state.loading && state.resources === null) {
    return (
      <SettingsSection title="Apps">
        <SettingsRow title="Loading workspace apps…" />
      </SettingsSection>
    );
  }

  if (state.error !== null) {
    return (
      <GatewayErrorState
        title="Apps"
        error={state.error}
        onRetry={reload}
        unauthenticatedNoun="workspace apps"
      />
    );
  }

  const resources = state.resources;
  if (!resources) return null;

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
                aria-label={state.refreshing ? "Refreshing apps" : "Refresh apps"}
                disabled={state.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={state.refreshing} />
          </TooltipTrigger>
          <TooltipPopup side="top">Refresh apps</TooltipPopup>
        </Tooltip>
        <Button size="sm" variant="outline" onClick={() => setImportMcpOpen(true)}>
          <GlobeIcon className="size-3.5" aria-hidden />
          Add MCP URL
        </Button>
        <Button size="sm" variant="outline" onClick={() => setCatalogOpen(true)}>
          <PlusIcon className="size-3.5" aria-hidden />
          Install from catalog
        </Button>
      </div>

      {actionError ? (
        <p role="alert" className="px-3 text-xs text-destructive sm:px-4">
          {actionError}
        </p>
      ) : null}

      {apps.length === 0 ? (
        <SettingsSection title="Apps">
          <SettingsRow
            title="No workspace apps installed yet. Install an app from the catalog or add a remote MCP server URL."
            description={
              state.catalog.length > 0
                ? `${state.catalog.length} catalog apps are available for ${workspace.name}.`
                : `Hosted apps installed in ${workspace.name} appear here.`
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => setCatalogOpen(true)}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  Install from catalog
                </Button>
                <Button size="sm" variant="outline" onClick={() => setImportMcpOpen(true)}>
                  <GlobeIcon className="size-3.5" aria-hidden />
                  Add MCP URL
                </Button>
              </div>
            }
          />
        </SettingsSection>
      ) : (
        <SettingsSection
          title="Workspace apps"
          description={`Hosted integrations and remote MCP servers in ${workspace.name}.`}
        >
          {apps.map((entry) => {
            const status = deriveAppStatus(entry.app);
            const audience = describeAppAudience(entry.access.audience);
            const editableAudience = canToggleAppAudience(entry.access);
            const source = describeAppSource(entry.app);
            const bound = summarizeBoundAccounts(entry);
            const metaParts = [source, bound.summary].filter((part): part is string =>
              Boolean(part),
            );
            const isUpdatingAccess = accessPendingAppId === entry.app.id;
            const isActivating = activatingAppId === entry.app.id;

            return (
              <SettingsRow
                key={entry.app.id}
                title={
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>{entry.app.name}</span>
                    <Badge variant={appStatusBadgeVariant(status)} size="sm">
                      {status.label}
                    </Badge>
                    {!editableAudience ? (
                      <Badge variant="outline" size="sm">
                        {audience.label}
                      </Badge>
                    ) : null}
                    {entry.access.canManage && !entry.access.canUse ? (
                      <Badge variant="outline" size="sm">
                        Manage only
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
                        disabled={isUpdatingAccess}
                        onValueChange={(value) => {
                          if (typeof value === "string") {
                            void handleAudienceChange(entry, value);
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={`Access for ${entry.app.name}`}
                          className="w-28"
                        >
                          <SelectValue>{audience.label}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="private">Only me</SelectItem>
                          <SelectItem value="everyone">Everyone</SelectItem>
                        </SelectPopup>
                      </Select>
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
                        {isActivating ? "Activating…" : "Activate"}
                      </Button>
                    ) : null}

                    {entry.access.canManage && bound.hasAppScopeControls ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setBoundAccountsAppId(entry.app.id)}
                      >
                        <KeyRoundIcon className="size-3.5" aria-hidden />
                        Accounts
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
                        Uninstall
                      </Button>
                    ) : null}
                  </div>
                }
              />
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
        catalog={state.catalog}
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
            <AlertDialogTitle>Uninstall {uninstallTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes {uninstallTarget?.name} from {workspace.name}. Any MCP connections using
              this app will stop working until it is reinstalled.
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

export function GatewayAppsTab() {
  return (
    <GatewayTabFrame title="Apps" tabHash="apps">
      {(workspace) => <GatewayAppsContent key={workspace.publicId} workspace={workspace} />}
    </GatewayTabFrame>
  );
}
