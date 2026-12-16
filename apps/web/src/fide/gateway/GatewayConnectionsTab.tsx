import type { FideWorkspace } from "@fide-work/auth";
import {
  CheckIcon,
  CopyIcon,
  PencilIcon,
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
import { gatewayClient, type GatewayError } from "./gatewayClient";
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
import type {
  GatewayMcpConnection,
  GatewayResourceAccount,
  GatewayResourceApp,
  GatewayResourceDirectory,
  GatewayRunTarget,
  GatewayToolMode,
  GatewayToolScope,
  GatewayToolSummary,
} from "./gatewaySchemas";
import { GatewayErrorState, GatewayTabFrame } from "./GatewayTabFrame";

interface ConnectionsLoadState {
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly connections: readonly GatewayMcpConnection[];
  readonly resources: GatewayResourceDirectory | null;
  readonly error: GatewayError | null;
}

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

async function loadGatewayConnections(
  workspacePublicId: string,
  signal: AbortSignal,
): Promise<ConnectionsLoadState | null> {
  const [connectionsResult, resourcesResult] = await Promise.all([
    gatewayClient.listMcpConnections(workspacePublicId, { signal }),
    gatewayClient.listResources(workspacePublicId, { signal }),
  ]);
  if (signal.aborted) return null;

  if (!connectionsResult.ok) {
    return {
      loading: false,
      refreshing: false,
      connections: [],
      resources: null,
      error: connectionsResult.error,
    };
  }

  if (!resourcesResult.ok) {
    return {
      loading: false,
      refreshing: false,
      connections: [],
      resources: null,
      error: resourcesResult.error,
    };
  }

  return {
    loading: false,
    refreshing: false,
    connections: connectionsResult.data,
    resources: resourcesResult.data,
    error: null,
  };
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
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onChange(readOnlyNames)}
            >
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
      const existingNames =
        draft.tools.kind === "selected" ? draft.tools.names : [];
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
                toggleRunTarget(
                  { kind: "account", id: singlePersonalChoice.id },
                  checked === true,
                )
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
                  onCheckedChange={(checked) =>
                    toggleRunTarget({ kind: "app" }, checked === true)
                  }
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
            onChange={(names) =>
              onChange({ ...draft, tools: { kind: "selected", names } })
            }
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
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly editingConnection: GatewayMcpConnection | null;
  readonly usableApps: readonly GatewayResourceApp[];
  readonly accounts: readonly GatewayResourceAccount[];
  readonly onSaved: () => void;
}) {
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

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen);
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
                            <span className="truncate text-sm font-medium text-foreground">
                              {appEntry.app.name}
                            </span>
                          </div>
                          <Badge variant="outline" size="sm">
                            {appEntry.access.audience.kind === "everyone"
                              ? "Everyone"
                              : appEntry.access.audience.kind === "groups"
                                ? "Shared with groups"
                                : "Only me"}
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
  );
}

function GatewayConnectionsContent({ workspace }: { readonly workspace: FideWorkspace }) {
  const [state, setState] = useState<ConnectionsLoadState>({
    loading: true,
    refreshing: false,
    connections: [],
    resources: null,
    error: null,
  });
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingConnection, setEditingConnection] = useState<GatewayMcpConnection | null>(null);
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const [revokeTarget, setRevokeTarget] = useState<GatewayMcpConnection | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [copiedConnectionId, setCopiedConnectionId] = useState<string | null>(null);
  const activeFetchRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = () => {
    activeFetchRef.current?.abort();
    const controller = new AbortController();
    activeFetchRef.current = controller;
    setState((prev) => ({
      ...prev,
      loading: prev.resources === null,
      refreshing: prev.resources !== null,
      error: null,
    }));
    void loadGatewayConnections(workspace.publicId, controller.signal).then((next) => {
      if (next !== null) setState(next);
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads workspace MCP connections and accessible resources from the gateway HTTP API
  useEffect(() => {
    const controller = new AbortController();
    activeFetchRef.current = controller;
    void loadGatewayConnections(workspace.publicId, controller.signal).then((next) => {
      if (next !== null) setState(next);
    });
    return () => {
      controller.abort();
      if (activeFetchRef.current === controller) {
        activeFetchRef.current = null;
      }
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, [workspace.publicId]);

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

  const handleCopyUrl = async (connection: GatewayMcpConnection) => {
    const ok = await copyToClipboard(connection.url);
    if (!ok) {
      toastManager.add({
        type: "error",
        title: "Could not copy MCP URL",
      });
      return;
    }
    setCopiedConnectionId(connection.id);
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedConnectionId(null);
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    setRevokeError(null);
    const result = await gatewayClient.revokeMcpConnection(workspace.publicId, revokeTarget.id);
    setRevoking(false);
    if (!result.ok) {
      const message = errorSummary(result.error);
      setRevokeError(message);
      toastManager.add({
        type: "error",
        title: "Could not revoke connection",
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: `Revoked "${revokeTarget.name}"`,
    });
    setRevokeTarget(null);
    setRevokeError(null);
    reload();
  };

  if (state.loading && state.resources === null) {
    return (
      <SettingsSection title="Connections">
        <SettingsRow title="Loading workspace connections…" />
      </SettingsSection>
    );
  }

  if (state.error !== null) {
    return (
      <GatewayErrorState
        title="Connections"
        error={state.error}
        onRetry={reload}
        unauthenticatedNoun="workspace connections"
      />
    );
  }

  const resources = state.resources;
  if (!resources) return null;

  const usableApps = resources.apps.filter((entry) => entry.access.canUse);
  const appsById = new Map(resources.apps.map((entry) => [entry.app.id, entry] as const));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 sm:px-4">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={state.refreshing ? "Refreshing connections" : "Refresh connections"}
                disabled={state.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={state.refreshing} />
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

      {state.connections.length === 0 ? (
        <SettingsSection title="Connections">
          <SettingsRow
            title="No connections yet. Create a connection to choose which apps, accounts, and tools an environment or external MCP client can reach."
            description={
              usableApps.length === 0
                ? "Install an app from the Apps tab first so you can include it in a connection."
                : "Each connection gives an environment or external MCP client its own scoped MCP URL."
            }
            control={
              usableApps.length > 0 ? (
                <Button size="sm" onClick={openCreateDialog}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  New connection
                </Button>
              ) : null
            }
          />
        </SettingsSection>
      ) : (
        <SettingsSection
          title="Connections"
          description="Your scoped MCP connections in this workspace. Each connection has its own URL and tool policy."
        >
          {state.connections.map((connection) => {
            const copied = copiedConnectionId === connection.id;
            const appsSummary = summarizeConnectionApps(connection, appsById);
            return (
              <SettingsRow
                key={connection.id}
                title={
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span>{connection.name}</span>
                    <Badge variant="outline" size="sm">
                      {formatToolModeLabel(connection.toolMode)}
                    </Badge>
                    <Badge variant="success" size="sm">
                      Active
                    </Badge>
                  </span>
                }
                description={appsSummary}
                control={
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleCopyUrl(connection)}
                    >
                      {copied ? (
                        <>
                          <CheckIcon className="size-3.5" aria-hidden />
                          Copied
                        </>
                      ) : (
                        <>
                          <CopyIcon className="size-3.5" aria-hidden />
                          Copy MCP URL
                        </>
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openEditDialog(connection)}
                    >
                      <PencilIcon className="size-3.5" aria-hidden />
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      onClick={() => {
                        setRevokeError(null);
                        setRevokeTarget(connection);
                      }}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden />
                      Revoke
                    </Button>
                  </div>
                }
              />
            );
          })}
        </SettingsSection>
      )}

      {editorOpen ? (
        <ConnectionEditorDialog
          key={`${workspace.publicId}:${editingConnection?.id ?? "new"}:${editorSessionKey}`}
          open={editorOpen}
          onOpenChange={setEditorOpen}
          workspacePublicId={workspace.publicId}
          editingConnection={editingConnection}
          usableApps={usableApps}
          accounts={resources.accounts}
          onSaved={reload}
        />
      ) : null}

      <AlertDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !revoking) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revokeTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Revoking this connection immediately cuts off every Fide environment and external MCP
              client using it.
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
    </div>
  );
}

export function GatewayConnectionsTab() {
  return (
    <GatewayTabFrame title="Connections" tabHash="connections">
      {(workspace) => <GatewayConnectionsContent key={workspace.publicId} workspace={workspace} />}
    </GatewayTabFrame>
  );
}
