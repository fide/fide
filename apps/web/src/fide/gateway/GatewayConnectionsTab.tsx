import { useGatewayAtoms } from "./gatewayQueries";
import type { FideWorkspace } from "@fide-work/auth";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  Link2Icon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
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
import { cn } from "~/lib/utils";
import { GatewayAppIcon } from "./GatewayAppIcon";
import { catalogIconsByPackage, resolveAppIcon } from "./gatewayAppIcon.logic";
import {
  connectTargetName,
  connectTargetUrl,
  FULL_ACCESS_NAME,
  fullAccessTarget,
  type WorkspaceConnectTarget,
} from "./gatewayAttach.logic";
import { gatewayClient, type GatewayError } from "./gatewayClient";
import { GatewayConnectedClients } from "./GatewayConnectedClients";
import {
  buildAppRunTargetOptions,
  buildConnectionAppsPayload,
  connectionToDraft,
  createDefaultAppDraft,
  DEFAULT_TOOL_MODE,
  formatToolModeLabel,
  generateConnectionId,
  runTargetKey,
  summarizeConnectionApps,
  TOOL_MODE_OPTIONS,
  validateConnectionDraft,
  type ConnectionAppDraft,
  type ConnectionFormDraft,
} from "./gatewayConnections.logic";
import { refreshGatewayConnectedClients, useGatewayQuery } from "./gatewayQueries";
import type {
  GatewayApp,
  GatewayAppIcon as GatewayAppIconData,
  GatewayMcpConnection,
  GatewayResourceAccount,
  GatewayResourceApp,
  GatewayRunTarget,
  GatewayToolMode,
  GatewayToolScope,
  GatewayToolSummary,
} from "./gatewaySchemas";
import { GatewayErrorState, GatewayTabFrame } from "./GatewayTabFrame";

type AppToolsState =
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly items: readonly GatewayToolSummary[] }
  | { readonly status: "error"; readonly message: string };

function errorSummary(error: GatewayError): string {
  if (error.kind === "api_error" && error.description) {
    return error.title ? `${error.title}: ${error.description}` : error.description;
  }
  return error.message;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function AppToolsPicker({
  appId,
  selectedNames,
  toolsState,
  onRetry,
  onChange,
}: {
  readonly appId: string;
  readonly selectedNames: readonly string[];
  readonly toolsState: AppToolsState | undefined;
  readonly onRetry: () => void;
  readonly onChange: (names: readonly string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const selectedSet = new Set(selectedNames);

  if (!toolsState || toolsState.status === "loading") {
    return <p className="text-xs text-muted-foreground">Loading app tools…</p>;
  }

  if (toolsState.status === "error") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2">
        <p className="text-xs text-destructive">{toolsState.message}</p>
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>
          <RefreshCwIcon className="size-3" aria-hidden />
          Retry
        </Button>
      </div>
    );
  }

  if (toolsState.items.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        This app does not expose any individual tools to select.
      </p>
    );
  }

  const normalizedQuery = search.trim().toLowerCase();
  const filteredTools =
    normalizedQuery.length === 0
      ? toolsState.items
      : toolsState.items.filter(
          (tool) =>
            tool.name.toLowerCase().includes(normalizedQuery) ||
            (tool.title?.toLowerCase().includes(normalizedQuery) ?? false) ||
            tool.description.toLowerCase().includes(normalizedQuery),
        );

  const readOnlyNames = toolsState.items
    .filter((tool) => tool.readOnly === true)
    .map((tool) => tool.name);

  const toggleTool = (toolName: string, checked: boolean) => {
    if (checked) {
      if (selectedSet.has(toolName)) return;
      onChange([...selectedNames, toolName]);
    } else {
      onChange(selectedNames.filter((name) => name !== toolName));
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/20 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-40 flex-1">
          <Input
            id={`gateway-tool-search-${appId}`}
            size="sm"
            placeholder="Filter tools…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" size="sm">
            {selectedNames.length} of {toolsState.items.length}
          </Badge>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onChange(toolsState.items.map((tool) => tool.name))}
          >
            All
          </Button>
          {readOnlyNames.length > 0 ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => onChange(readOnlyNames)}>
              Read-only
            </Button>
          ) : null}
          {selectedNames.length > 0 ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => onChange([])}>
              Clear
            </Button>
          ) : null}
        </div>
      </div>

      {filteredTools.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">No tools match "{search.trim()}".</p>
      ) : (
        <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
          {filteredTools.map((tool) => {
            const checked = selectedSet.has(tool.name);
            const checkboxId = `gateway-tool-${appId}-${tool.name}`;
            return (
              <label
                key={tool.name}
                htmlFor={checkboxId}
                className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/50"
              >
                <Checkbox
                  id={checkboxId}
                  className="mt-0.5"
                  checked={checked}
                  onCheckedChange={(nextChecked) => toggleTool(tool.name, nextChecked === true)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {tool.title || tool.name}
                    </span>
                    {tool.title && tool.title !== tool.name ? (
                      <span className="truncate font-mono text-2xs text-muted-foreground">
                        {tool.name}
                      </span>
                    ) : null}
                    {tool.readOnly === true ? (
                      <Badge variant="outline" size="sm">
                        Read-only
                      </Badge>
                    ) : null}
                  </div>
                  {tool.description ? (
                    <p className="line-clamp-2 text-2xs text-muted-foreground">
                      {tool.description}
                    </p>
                  ) : null}
                </div>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ConnectionAppConfig({
  appEntry,
  draft,
  accounts,
  issue,
  toolsState,
  onRetryTools,
  onChange,
}: {
  readonly appEntry: GatewayResourceApp;
  readonly draft: ConnectionAppDraft;
  readonly accounts: readonly GatewayResourceAccount[];
  readonly issue: string | undefined;
  readonly toolsState: AppToolsState | undefined;
  readonly onRetryTools: () => void;
  readonly onChange: (next: ConnectionAppDraft) => void;
}) {
  const options = buildAppRunTargetOptions(appEntry, accounts);
  const selectedTargetKeys = new Set(draft.runsAs.map(runTargetKey));

  const toggleRunTarget = (target: GatewayRunTarget, checked: boolean) => {
    const key = runTargetKey(target);
    if (checked) {
      if (selectedTargetKeys.has(key)) return;
      onChange({ ...draft, runsAs: [...draft.runsAs, target] });
    } else {
      onChange({
        ...draft,
        runsAs: draft.runsAs.filter((existing) => runTargetKey(existing) !== key),
      });
    }
  };

  const handleScopeKindChange = (kind: GatewayToolScope["kind"]) => {
    if (kind === "selected") {
      const existingNames = draft.tools.kind === "selected" ? draft.tools.names : [];
      onChange({ ...draft, tools: { kind: "selected", names: existingNames } });
    } else {
      onChange({ ...draft, tools: { kind } });
    }
  };

  const hasMultipleRunChoices =
    options.personalAccounts.length > 0 &&
    (options.allowAppTarget || options.personalAccounts.length > 1);
  const singlePersonalChoice =
    !options.allowAppTarget && options.personalAccounts.length === 1
      ? options.personalAccounts[0]
      : undefined;

  return (
    <div className="mt-2.5 space-y-3 border-t border-border pt-2.5 pl-6">
      <div className="space-y-1.5">
        <span className="text-xs font-medium text-foreground">Runs as</span>
        {options.allowAppTarget && options.personalAccounts.length === 0 ? (
          <p className="text-xs text-muted-foreground">{options.appTargetLabel}</p>
        ) : options.requiresPersonalAccount && options.personalAccounts.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Connect a {options.missingProviderNames.join(" or ")} account in the Accounts tab first.
          </p>
        ) : singlePersonalChoice && !hasMultipleRunChoices ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id={`gateway-run-${appEntry.app.id}-${singlePersonalChoice.id}`}
              checked={selectedTargetKeys.has(`account:${singlePersonalChoice.id}`)}
              onCheckedChange={(checked) =>
                toggleRunTarget({ kind: "account", id: singlePersonalChoice.id }, checked === true)
              }
            />
            <label
              htmlFor={`gateway-run-${appEntry.app.id}-${singlePersonalChoice.id}`}
              className="cursor-pointer text-xs text-foreground"
            >
              {singlePersonalChoice.label}{" "}
              <span className="text-muted-foreground">
                ({singlePersonalChoice.providerName}
                {singlePersonalChoice.linked ? " · linked" : ""})
              </span>
            </label>
          </div>
        ) : (
          <div className="space-y-1.5">
            {options.allowAppTarget ? (
              <label
                htmlFor={`gateway-run-${appEntry.app.id}-app`}
                className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
              >
                <Checkbox
                  id={`gateway-run-${appEntry.app.id}-app`}
                  checked={selectedTargetKeys.has("app")}
                  onCheckedChange={(checked) => toggleRunTarget({ kind: "app" }, checked === true)}
                />
                <span>{options.appTargetLabel}</span>
              </label>
            ) : null}
            {options.personalAccounts.map((account) => {
              const target: GatewayRunTarget = { kind: "account", id: account.id };
              const checkboxId = `gateway-run-${appEntry.app.id}-${account.id}`;
              return (
                <label
                  key={account.id}
                  htmlFor={checkboxId}
                  className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                >
                  <Checkbox
                    id={checkboxId}
                    checked={selectedTargetKeys.has(runTargetKey(target))}
                    onCheckedChange={(checked) => toggleRunTarget(target, checked === true)}
                  />
                  <span>
                    {account.label}{" "}
                    <span className="text-muted-foreground">
                      ({account.providerName}
                      {account.linked ? " · linked" : ""})
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`gateway-scope-${appEntry.app.id}`}>Tools</Label>
        <Select
          value={draft.tools.kind}
          onValueChange={(value) => {
            if (value === "all" || value === "readOnly" || value === "selected") {
              handleScopeKindChange(value);
            }
          }}
        >
          <SelectTrigger id={`gateway-scope-${appEntry.app.id}`} size="sm">
            <SelectValue>
              {draft.tools.kind === "all"
                ? "All tools"
                : draft.tools.kind === "readOnly"
                  ? "Read-only tools"
                  : "Selected tools"}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">All tools</SelectItem>
            <SelectItem value="readOnly">Read-only tools</SelectItem>
            <SelectItem value="selected">Selected tools</SelectItem>
          </SelectPopup>
        </Select>

        {draft.tools.kind === "selected" ? (
          <AppToolsPicker
            appId={appEntry.app.id}
            selectedNames={draft.tools.names}
            toolsState={toolsState}
            onRetry={onRetryTools}
            onChange={(names) => onChange({ ...draft, tools: { kind: "selected", names } })}
          />
        ) : null}
      </div>

      {issue ? (
        <p role="alert" className="text-xs text-destructive">
          {issue}
        </p>
      ) : null}
    </div>
  );
}

function ConnectionEditorDialog({
  open,
  onOpenChange,
  workspacePublicId,
  editingConnection,
  usableApps,
  accounts,
  onSaved,
  onRevoked,
  catalogIcons,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly editingConnection: GatewayMcpConnection | null;
  readonly usableApps: readonly GatewayResourceApp[];
  readonly accounts: readonly GatewayResourceAccount[];
  readonly onSaved: () => void;
  readonly onRevoked: () => void;
  readonly catalogIcons: ReadonlyMap<string, readonly GatewayAppIconData[]>;
}) {
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ConnectionFormDraft>(() =>
    editingConnection
      ? connectionToDraft(editingConnection)
      : { name: "", toolMode: DEFAULT_TOOL_MODE, apps: [] },
  );
  const [toolsByApp, setToolsByApp] = useState<ReadonlyMap<string, AppToolsState>>(new Map());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const toolControllersRef = useRef<Map<string, AbortController>>(new Map());
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const usableAppsById = new Map(usableApps.map((entry) => [entry.app.id, entry] as const));
  const draftAppsById = new Map(draft.apps.map((item) => [item.appId, item] as const));
  const unavailableSelectedApps = draft.apps.filter((item) => !usableAppsById.has(item.appId));

  const fetchToolsForApp = (appId: string, showLoadingState: boolean) => {
    toolControllersRef.current.get(appId)?.abort();
    const controller = new AbortController();
    toolControllersRef.current.set(appId, controller);

    if (showLoadingState) {
      setToolsByApp((prev) => {
        const next = new Map(prev);
        next.set(appId, { status: "loading" });
        return next;
      });
    }

    void gatewayClient
      .listAppTools(workspacePublicId, appId, undefined, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setToolsByApp((prev) => {
          const next = new Map(prev);
          if (result.ok) {
            next.set(appId, { status: "loaded", items: result.data.items });
          } else {
            next.set(appId, { status: "error", message: errorSummary(result.error) });
          }
          return next;
        });
      });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads per-app tool lists for apps already configured with selected-tool scope and aborts requests on unmount
  useEffect(() => {
    const initialSelectedAppIds = (editingConnection?.policy.apps ?? [])
      .filter((item) => item.tools.kind === "selected")
      .map((item) => item.app);

    for (const appId of initialSelectedAppIds) {
      const controller = new AbortController();
      toolControllersRef.current.set(appId, controller);
      void gatewayClient
        .listAppTools(workspacePublicId, appId, undefined, { signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return;
          setToolsByApp((prev) => {
            const next = new Map(prev);
            if (result.ok) {
              next.set(appId, { status: "loaded", items: result.data.items });
            } else {
              next.set(appId, { status: "error", message: errorSummary(result.error) });
            }
            return next;
          });
        });
    }

    return () => {
      for (const controller of toolControllersRef.current.values()) {
        controller.abort();
      }
      toolControllersRef.current.clear();
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, [workspacePublicId, editingConnection]);

  const validation = validateConnectionDraft(draft, usableAppsById, accounts);
  const selectedToolMode =
    TOOL_MODE_OPTIONS.find((option) => option.value === draft.toolMode) ?? TOOL_MODE_OPTIONS[0];

  const handleToggleApp = (appEntry: GatewayResourceApp, checked: boolean) => {
    setSubmitError(null);
    if (checked) {
      if (draftAppsById.has(appEntry.app.id)) return;
      const appDraft = createDefaultAppDraft(appEntry, accounts);
      setDraft((prev) => ({ ...prev, apps: [...prev.apps, appDraft] }));
    } else {
      setDraft((prev) => ({
        ...prev,
        apps: prev.apps.filter((item) => item.appId !== appEntry.app.id),
      }));
    }
  };

  const handleUpdateAppDraft = (nextApp: ConnectionAppDraft) => {
    setSubmitError(null);
    setDraft((prev) => ({
      ...prev,
      apps: prev.apps.map((item) => (item.appId === nextApp.appId ? nextApp : item)),
    }));
    if (
      nextApp.tools.kind === "selected" &&
      !toolsByApp.has(nextApp.appId) &&
      !toolControllersRef.current.has(nextApp.appId)
    ) {
      fetchToolsForApp(nextApp.appId, true);
    }
  };

  const handleRemoveUnavailableApp = (appId: string) => {
    setSubmitError(null);
    setDraft((prev) => ({
      ...prev,
      apps: prev.apps.filter((item) => item.appId !== appId),
    }));
  };

  const handleCopyEditingUrl = async () => {
    if (!editingConnection) return;
    const ok = await copyToClipboard(editingConnection.url);
    if (!ok) {
      toastManager.add({ type: "error", title: "Could not copy MCP URL" });
      return;
    }
    setCopiedUrl(true);
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedUrl(false);
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validation.valid || submitting) return;

    setSubmitting(true);
    setSubmitError(null);
    const trimmedName = draft.name.trim();
    const appsPayload = buildConnectionAppsPayload(draft.apps);

    const result = editingConnection
      ? await gatewayClient.updateMcpConnection(workspacePublicId, editingConnection.id, {
          name: trimmedName,
          apps: appsPayload,
          toolMode: draft.toolMode,
        })
      : await gatewayClient.createMcpConnection(workspacePublicId, {
          id: generateConnectionId(),
          name: trimmedName,
          apps: appsPayload,
          toolMode: draft.toolMode,
        });

    setSubmitting(false);
    if (!result.ok) {
      setSubmitError(errorSummary(result.error));
      return;
    }

    toastManager.add({
      type: "success",
      title: editingConnection
        ? `Updated connection "${trimmedName}"`
        : `Created connection "${trimmedName}"`,
    });
    onOpenChange(false);
    onSaved();
  };

  const handleConfirmRevoke = async () => {
    if (!editingConnection || revoking) return;
    setRevoking(true);
    setRevokeError(null);
    const result = await gatewayClient.revokeMcpConnection(workspacePublicId, editingConnection.id);
    setRevoking(false);
    if (!result.ok) {
      setRevokeError(errorSummary(result.error));
      return;
    }
    toastManager.add({ type: "success", title: `Revoked "${editingConnection.name}"` });
    setRevokeOpen(false);
    onOpenChange(false);
    onRevoked();
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!submitting && !revoking) onOpenChange(nextOpen);
        }}
      >
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingConnection ? "Edit connection" : "New connection"}</DialogTitle>
            <DialogDescription>
              {editingConnection
                ? "Update which apps, accounts, and tools this MCP connection can reach."
                : "Choose which apps, accounts, and tools this MCP connection can reach."}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <form
              id="gateway-connection-form"
              className="space-y-4"
              onSubmit={(event) => void handleSubmit(event)}
            >
              {submitError ? (
                <p role="alert" className="text-xs text-destructive">
                  {submitError}
                </p>
              ) : null}

              {editingConnection ? (
                <div className="space-y-1.5">
                  <Label htmlFor="gateway-connection-url">MCP URL</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="gateway-connection-url"
                      size="sm"
                      readOnly
                      value={editingConnection.url}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyEditingUrl()}
                    >
                      {copiedUrl ? (
                        <>
                          <CheckIcon className="size-3.5" aria-hidden />
                          Copied
                        </>
                      ) : (
                        <>
                          <CopyIcon className="size-3.5" aria-hidden />
                          Copy
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="gateway-connection-name">Name *</Label>
                <Input
                  id="gateway-connection-name"
                  size="sm"
                  required
                  maxLength={80}
                  placeholder="e.g. Read-only GitHub"
                  value={draft.name}
                  onChange={(event) => {
                    setSubmitError(null);
                    setDraft((prev) => ({ ...prev, name: event.target.value }));
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-connection-tool-mode">Tool mode</Label>
                <Select
                  value={draft.toolMode}
                  onValueChange={(value) => {
                    if (
                      value === "optimized" ||
                      value === "per-app" ||
                      value === "all-tools" ||
                      value === "legacy"
                    ) {
                      setDraft((prev) => ({ ...prev, toolMode: value as GatewayToolMode }));
                    }
                  }}
                >
                  <SelectTrigger id="gateway-connection-tool-mode" size="sm">
                    <SelectValue>{formatToolModeLabel(draft.toolMode)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {TOOL_MODE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {selectedToolMode ? (
                  <p className="text-xs text-muted-foreground">{selectedToolMode.description}</p>
                ) : null}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">Apps</span>
                  <span className="text-xs text-muted-foreground">
                    {draft.apps.length} selected
                  </span>
                </div>

                {unavailableSelectedApps.length > 0 ? (
                  <div className="space-y-2">
                    {unavailableSelectedApps.map((item) => (
                      <div
                        key={item.appId}
                        className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">
                            Unavailable app ({item.appId})
                          </p>
                          <p className="text-xs text-destructive">
                            {validation.appIssues.get(item.appId)}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => handleRemoveUnavailableApp(item.appId)}
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : null}

                {usableApps.length === 0 ? (
                  <div className="rounded-lg border border-border px-3 py-3">
                    <p className="text-xs text-muted-foreground">
                      No accessible apps are installed yet. Install an app from the Apps tab first.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {usableApps.map((appEntry) => {
                      const appDraft = draftAppsById.get(appEntry.app.id);
                      const checked = appDraft !== undefined;
                      const checkboxId = `gateway-app-select-${appEntry.app.id}`;
                      return (
                        <div
                          key={appEntry.app.id}
                          className="rounded-lg border border-border px-3 py-2.5"
                        >
                          <label
                            htmlFor={checkboxId}
                            className="flex cursor-pointer items-center justify-between gap-3"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <Checkbox
                                id={checkboxId}
                                checked={checked}
                                onCheckedChange={(nextChecked) =>
                                  handleToggleApp(appEntry, nextChecked === true)
                                }
                              />
                              <GatewayAppIcon
                                source={resolveAppIcon(appEntry.app, catalogIcons)}
                                size="sm"
                              />
                              <span className="truncate text-sm font-medium text-foreground">
                                {appEntry.app.name}
                              </span>
                            </div>
                            <Badge variant="outline" size="sm">
                              {appEntry.access.audience.kind === "everyone"
                                ? "Everyone"
                                : appEntry.access.audience.kind === "groups"
                                  ? "Shared with groups"
                                  : "Only you"}
                            </Badge>
                          </label>

                          {appDraft ? (
                            <ConnectionAppConfig
                              appEntry={appEntry}
                              draft={appDraft}
                              accounts={accounts}
                              issue={validation.appIssues.get(appEntry.app.id)}
                              toolsState={toolsByApp.get(appEntry.app.id)}
                              onRetryTools={() => fetchToolsForApp(appEntry.app.id, true)}
                              onChange={handleUpdateAppDraft}
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </form>
          </DialogPanel>

          <DialogFooter>
            {editingConnection ? (
              <Button
                size="sm"
                variant="ghost-muted"
                className="sm:mr-auto"
                disabled={submitting || revoking}
                onClick={() => {
                  setRevokeError(null);
                  setRevokeOpen(true);
                }}
              >
                <Trash2Icon className="size-3.5" aria-hidden />
                Revoke connection
              </Button>
            ) : null}
            <DialogClose render={<Button size="sm" variant="outline" disabled={submitting} />}>
              Cancel
            </DialogClose>
            <Button
              size="sm"
              type="submit"
              form="gateway-connection-form"
              disabled={!validation.valid || submitting}
            >
              {submitting
                ? editingConnection
                  ? "Saving…"
                  : "Creating…"
                : editingConnection
                  ? "Save changes"
                  : "Create connection"}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <AlertDialog
        open={revokeOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !revoking) {
            setRevokeOpen(false);
            setRevokeError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {editingConnection?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Every Fide environment and external MCP client using this connection loses access on
              its next call. To cut off one client only, revoke it under Connected clients.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {revokeError ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {revokeError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={revoking} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
            >
              {revoking ? "Revoking…" : "Revoke connection"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

type ConnectAction = "copy" | "attach";

function ConnectMenu({
  label,
  disabledReason,
  onSelect,
}: {
  readonly label: string;
  readonly disabledReason?: string | undefined;
  readonly onSelect: (action: ConnectAction) => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="outline"
            aria-label={`Connect ${label}`}
            disabled={disabledReason !== undefined}
            title={disabledReason}
          />
        }
      >
        Connect
        <ChevronDownIcon className="size-3" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => onSelect("copy")}>
          <CopyIcon aria-hidden />
          Copy MCP URL
        </MenuItem>
        <MenuItem onClick={() => onSelect("attach")}>
          <Link2Icon aria-hidden />
          Attach to environment
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function AppIconStack({
  apps,
  catalogIcons,
}: {
  readonly apps: readonly GatewayApp[];
  readonly catalogIcons: ReadonlyMap<string, readonly GatewayAppIconData[]>;
}) {
  const shown = apps.slice(0, 4);
  return (
    <span className="flex items-center -space-x-1.5">
      {shown.map((app) => (
        <GatewayAppIcon
          key={app.id}
          source={resolveAppIcon(app, catalogIcons)}
          className="ring-2 ring-card"
        />
      ))}
      {apps.length > shown.length ? (
        <span className="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-muted text-xs text-muted-foreground ring-2 ring-card">
          +{apps.length - shown.length}
        </span>
      ) : null}
    </span>
  );
}

const CARD_CLASS =
  "relative flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 text-left";

function FullAccessCard({
  apps,
  catalogIcons,
  disabledReason,
  onConnect,
}: {
  readonly apps: readonly GatewayApp[];
  readonly catalogIcons: ReadonlyMap<string, readonly GatewayAppIconData[]>;
  readonly disabledReason: string | undefined;
  readonly onConnect: (action: ConnectAction) => void;
}) {
  return (
    <div className={CARD_CLASS}>
      <div className="flex items-start justify-between gap-2">
        <AppIconStack apps={apps} catalogIcons={catalogIcons} />
        <ConnectMenu
          label={FULL_ACCESS_NAME}
          disabledReason={disabledReason}
          onSelect={onConnect}
        />
      </div>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium text-foreground">{FULL_ACCESS_NAME}</span>
          <Badge variant="info" size="sm">
            Default
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {apps.length === 0
            ? "No apps you can use yet."
            : `Every app you can use: ${apps.map((app) => app.name).join(", ")}.`}
        </p>
        {disabledReason !== undefined ? (
          <p role="status" className="text-xs text-muted-foreground">
            {disabledReason}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ConnectionCard({
  connection,
  appsById,
  catalogIcons,
  onEdit,
  onConnect,
}: {
  readonly connection: GatewayMcpConnection;
  readonly appsById: ReadonlyMap<string, GatewayResourceApp>;
  readonly catalogIcons: ReadonlyMap<string, readonly GatewayAppIconData[]>;
  readonly onEdit: () => void;
  readonly onConnect: (action: ConnectAction) => void;
}) {
  const apps = connection.policy.apps.flatMap((entry) => {
    const app = appsById.get(entry.app)?.app;
    return app === undefined ? [] : [app];
  });
  return (
    <div className={cn(CARD_CLASS, "transition-colors hover:bg-accent/50")}>
      <button
        type="button"
        aria-label={`Edit ${connection.name}`}
        className="absolute inset-0 cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onEdit}
      />
      <div className="pointer-events-none flex items-start justify-between gap-2">
        <AppIconStack apps={apps} catalogIcons={catalogIcons} />
        <span className="pointer-events-auto relative z-10">
          <ConnectMenu label={connection.name} onSelect={onConnect} />
        </span>
      </div>
      <div className="pointer-events-none min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">{connection.name}</span>
          <Badge variant="outline" size="sm">
            {formatToolModeLabel(connection.toolMode)}
          </Badge>
        </div>
        <p className="line-clamp-2 text-xs text-muted-foreground">
          {summarizeConnectionApps(connection, appsById)}
        </p>
      </div>
    </div>
  );
}

function FullAccessDialog({
  action,
  workspaceName,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly action: ConnectAction | null;
  readonly workspaceName: string;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={action !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Connect with Full access?</AlertDialogTitle>
          <AlertDialogDescription>
            Full access reaches every app you can use in {workspaceName}, and grows as apps are
            shared with you. When the client signs in, choose {workspaceName}. Shared environments
            can&apos;t use Full access; give them a scoped connection instead.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={busy} />}>
            Cancel
          </AlertDialogClose>
          <Button disabled={busy} onClick={onConfirm}>
            {action === "attach" ? "Choose environment" : "Copy MCP URL"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function GatewayConnectionsContent({
  workspace,
  onAttachToEnvironment,
}: {
  readonly workspace: FideWorkspace;
  readonly onAttachToEnvironment: (target: WorkspaceConnectTarget) => void;
}) {
  const query = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayConnectionsAtom(workspace.publicId),
  );
  const clients = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayConnectedClientsAtom(workspace.publicId),
  );
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingConnection, setEditingConnection] = useState<GatewayMcpConnection | null>(null);
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const [fullAccessAction, setFullAccessAction] = useState<ConnectAction | null>(null);

  const reload = () => {
    query.refresh();
    refreshGatewayConnectedClients(workspace.publicId);
  };

  const openCreateDialog = () => {
    setEditingConnection(null);
    setEditorSessionKey((prev) => prev + 1);
    setEditorOpen(true);
  };

  const openEditDialog = (connection: GatewayMcpConnection) => {
    setEditingConnection(connection);
    setEditorSessionKey((prev) => prev + 1);
    setEditorOpen(true);
  };

  const runConnect = async (target: WorkspaceConnectTarget, action: ConnectAction) => {
    if (action === "attach") {
      onAttachToEnvironment(target);
      return;
    }
    const ok = await copyToClipboard(connectTargetUrl(target));
    toastManager.add(
      ok
        ? { type: "success", title: `Copied the MCP URL for ${connectTargetName(target)}` }
        : { type: "error", title: "Could not copy MCP URL" },
    );
  };

  if (query.loading) {
    return (
      <SettingsSection title="Connections">
        <SettingsRow title="Loading workspace connections…" />
      </SettingsSection>
    );
  }

  if (query.error !== null) {
    return (
      <GatewayErrorState
        title="Connections"
        error={query.error}
        onRetry={reload}
        unauthenticatedNoun="workspace connections"
      />
    );
  }

  if (query.data === null) return null;
  const { connections, resources, catalog } = query.data;

  const usableApps = resources.apps.filter((entry) => entry.access.canUse);
  const appsById = new Map(resources.apps.map((entry) => [entry.app.id, entry] as const));
  const catalogIcons = catalogIconsByPackage(catalog);
  const fullAccess = clients.data === null ? null : fullAccessTarget(clients.data.gatewayOrigin);
  const fullAccessDisabledReason =
    fullAccess !== null
      ? undefined
      : clients.error !== null
        ? `Full access is unavailable: ${clients.error.message}`
        : "Loading…";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 sm:px-4">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={query.refreshing ? "Refreshing connections" : "Refresh connections"}
                disabled={query.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={query.refreshing} />
          </TooltipTrigger>
          <TooltipPopup side="top">Refresh connections</TooltipPopup>
        </Tooltip>
        <Button
          size="sm"
          variant="outline"
          disabled={usableApps.length === 0}
          onClick={openCreateDialog}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          New connection
        </Button>
      </div>

      <section aria-label="Connections" className="space-y-2 px-3 sm:px-4">
        <p className="text-xs text-muted-foreground">
          {usableApps.length === 0
            ? "Install an app from the Apps tab first so you can include it in a connection."
            : "Each connection has its own MCP URL and limits which apps, accounts, and tools a client can reach."}
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FullAccessCard
            apps={usableApps.map((entry) => entry.app)}
            catalogIcons={catalogIcons}
            disabledReason={fullAccessDisabledReason}
            onConnect={setFullAccessAction}
          />
          {connections.map((connection) => (
            <ConnectionCard
              key={connection.id}
              connection={connection}
              appsById={appsById}
              catalogIcons={catalogIcons}
              onEdit={() => openEditDialog(connection)}
              onConnect={(action) => void runConnect({ kind: "scoped", connection }, action)}
            />
          ))}
        </div>
      </section>

      <GatewayConnectedClients
        workspacePublicId={workspace.publicId}
        query={clients}
        onRevoked={() => refreshGatewayConnectedClients(workspace.publicId)}
      />

      {editorOpen ? (
        <ConnectionEditorDialog
          key={`${workspace.publicId}:${editingConnection?.id ?? "new"}:${editorSessionKey}`}
          open={editorOpen}
          onOpenChange={setEditorOpen}
          workspacePublicId={workspace.publicId}
          editingConnection={editingConnection}
          usableApps={usableApps}
          accounts={resources.accounts}
          onSaved={query.refresh}
          onRevoked={reload}
          catalogIcons={catalogIcons}
        />
      ) : null}

      <FullAccessDialog
        action={fullAccessAction}
        workspaceName={workspace.name}
        busy={false}
        onCancel={() => setFullAccessAction(null)}
        onConfirm={() => {
          const action = fullAccessAction;
          setFullAccessAction(null);
          if (action !== null && fullAccess !== null) void runConnect(fullAccess, action);
        }}
      />
    </div>
  );
}

export function GatewayConnectionsTab({
  onAttachToEnvironment,
}: {
  readonly onAttachToEnvironment: (target: WorkspaceConnectTarget) => void;
}) {
  return (
    <GatewayTabFrame title="Connections">
      {(workspace) => (
        <GatewayConnectionsContent
          key={workspace.publicId}
          workspace={workspace}
          onAttachToEnvironment={onAttachToEnvironment}
        />
      )}
    </GatewayTabFrame>
  );
}
