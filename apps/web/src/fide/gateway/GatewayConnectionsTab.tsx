import { useToolsFilter } from "../ToolsFilters";
import { ToolsLoading } from "../ToolsLoading";
import { GatewayTable, gatewayRow } from "./GatewayTable";

import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { DialogNavItem } from "../DialogNavItem";
import { ToolDetailDialog, ToolDetailPopup } from "../ToolDetailDialog";
import {
  connectionDetail,
  connectionHash,
  connectionTabs,
  type ConnectionTab,
} from "./gatewayTabs";
import { useGatewayAtoms } from "./gatewayQueries";
import { connectionServerName, FULL_ACCESS_NAME } from "./manageProjects.logic";
import { ManageProjects, useProjectChanges } from "./ManageProjects";
import { ProjectAccess, useSwitchProject } from "./ProjectAccess";
import { ensureLocalApi } from "~/localApi";
import { GatewayDialogHeading, GatewayDialogSidebar, ToolPicker } from "./GatewayDialogHeading";
import { FideWorkspaceSelector } from "../FideAccountMenu";
import type { FideWorkspace } from "../workspaceApi";
import {
  CheckIcon,
  BoxesIcon,
  ListIcon,
  TerminalIcon,
  SlidersHorizontalIcon,
  FolderIcon,
  ShieldCheckIcon,
  PlugIcon,
  ChevronRightIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { lazy, Suspense, type ReactNode, useEffect, useRef, useState } from "react";
import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";

import { SettingsSection } from "~/components/settings/settingsLayout";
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
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup } from "~/components/ui/radio-group";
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

import { AppIconStack, GatewayAppIcon } from "./GatewayAppIcon";
import { catalogIconsByPackage, resolveAppIcon } from "./gatewayAppIcon.logic";
import {
  gatewayClient,
  type GatewayError,
  type GatewayConnectedClients as ClientsData,
} from "./gatewayClient";
import { GatewayConnectedClients } from "./GatewayConnectedClients";
import {
  buildAppRunTargetOptions,
  buildConnectionAppsPayload,
  connectionToDraft,
  connectionAccountLabel,
  createDefaultAppDraft,
  DEFAULT_TOOL_MODE,
  enabledToolNames,
  filterConnectionTools,
  toolFilters,
  changeToolSelection,
  formatToolScopeSummary,
  generateConnectionId,
  runTargetKey,
  summarizeConnectionApps,
  TOOL_MODE_OPTIONS,
  validateConnectionDraft,
  type ConnectionAppDraft,
  type ConnectionFormDraft,
} from "./gatewayConnections.logic";
import {
  refreshGatewayConnectedClients,
  useGatewayQuery,
  type GatewayQueryView,
} from "./gatewayQueries";
import type {
  GatewayApp,
  GatewayAppIcon as GatewayAppIconData,
  GatewayConnectedClient,
  GatewayMcpConnection,
  GatewayResourceAccount,
  GatewayResourceApp,
  GatewayRunTarget,
  GatewayToolMode,
  GatewayToolScope,
  GatewayToolSummary,
} from "./gatewaySchemas";
import { GatewayErrorState } from "./GatewayErrorState";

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

const discoveryIcons = {
  optimized: SlidersHorizontalIcon,
  "per-app": BoxesIcon,
  "all-tools": ListIcon,
  legacy: TerminalIcon,
} satisfies Record<GatewayToolMode, typeof SlidersHorizontalIcon>;

const ConnectGuide = lazy(() => import("./connect/ConnectGuide"));

function ToolInfo({ tool }: { tool: GatewayToolSummary }) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-medium wrap-anywhere text-foreground">
          {tool.title || tool.name}
        </span>
        {tool.title && tool.title !== tool.name ? (
          <span className="font-mono text-2xs wrap-anywhere text-muted-foreground">
            {tool.name}
          </span>
        ) : null}
        <Badge variant="outline" size="sm">
          {tool.readOnly === true ? "Read" : "Write"}
        </Badge>
      </div>
      {tool.description ? (
        <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">{tool.description}</p>
      ) : null}
    </div>
  );
}

function AppName({ name, account }: { name: string; account: string }) {
  return (
    <span className="min-w-0 text-start">
      <span className="block truncate text-sm font-medium">{name}</span>
      <span className="block wrap-anywhere text-xs font-normal text-muted-foreground">
        {account}
      </span>
    </span>
  );
}

function AppToolPermissions({
  app,
  account,
  icon,
  checkbox,
  children,
  scope,
  state,
  load,
  retry,
  onChange,
}: {
  app: GatewayApp;
  account: string;
  icon: ReactNode;
  checkbox: ReactNode;
  children: ReactNode;
  scope: GatewayToolScope;
  state: AppToolsState | undefined;
  load: () => void;
  retry: () => void;
  onChange: ((scope: GatewayToolScope) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useToolsFilter(`toolSearch:${app.id}`, "");
  const items = state?.status === "loaded" ? state.items : [];
  const enabled = enabledToolNames(items, scope);
  const [filter, setFilter] = useToolsFilter(`toolFilter:${app.id}`, "All");
  const { tools: filtered, counts } = filterConnectionTools(
    open ? items : [],
    enabled,
    filter,
    search,
  );
  const expand = () => {
    setOpen(true);
    load();
  };
  const toggle = () => (open ? setOpen(false) : expand());
  return (
    <section className="@container/tool-app rounded-lg border">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-3 pb-3 @min-[24rem]/tool-app:grid-cols-[minmax(0,1fr)_10rem_auto] @min-[24rem]/tool-app:pb-0">
        <div className="col-span-full flex min-w-0 items-center gap-2.5 @min-[24rem]/tool-app:col-span-1">
          {checkbox}
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-3 text-start"
          >
            {icon}
            <AppName name={app.name} account={account} />
            {state?.status === "loaded" && (
              <span className="shrink-0 text-xs text-muted-foreground">{items.length}</span>
            )}
          </button>
        </div>
        {onChange ? (
          <Select
            value={scope.kind}
            onValueChange={(value) => {
              if (value === scope.kind) return;
              if (value === "selected") {
                expand();
                onChange({ kind: "selected", names: [] });
              } else if (value === "all" || value === "readOnly") onChange({ kind: value });
            }}
          >
            <SelectTrigger
              size="sm"
              className="min-w-0"
              aria-label={`Tool permissions for ${app.name}`}
            >
              <SelectValue>
                {scope.kind === "selected" ? "Selected tools" : formatToolScopeSummary(scope)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">All tools</SelectItem>
              <SelectItem value="readOnly">Read-only tools</SelectItem>
              <SelectItem value="selected">Selected tools</SelectItem>
            </SelectPopup>
          </Select>
        ) : (
          <span className="text-xs text-muted-foreground @min-[24rem]/tool-app:text-end">
            All tools
          </span>
        )}
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={`Tools for ${app.name}`}
          aria-expanded={open}
          onClick={toggle}
        >
          <ChevronRightIcon aria-hidden className={open ? "rotate-90" : undefined} />
        </Button>
      </div>
      {children}
      {scope.kind === "selected" && scope.names.length > 0 && (
        <p className="pb-2 ps-10 text-xs text-muted-foreground">
          {scope.names.length} selected · New tools stay off
        </p>
      )}
      {open && (
        <div className="space-y-2 border-t p-3">
          {!state || state.status === "loading" ? (
            <ToolsLoading label="Loading app tools" />
          ) : state.status === "error" ? (
            <div role="alert" className="flex items-center justify-between gap-2">
              <span className="text-destructive">{state.message}</span>
              <Button type="button" size="sm" variant="outline" onClick={retry}>
                Retry
              </Button>
            </div>
          ) : items.length === 0 ? (
            <p>No tools available.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-[1_1_10rem]">
                  <Input
                    size="sm"
                    aria-label={`Search ${app.name} tools`}
                    placeholder={`Search ${items.length} tools…`}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.preventDefault();
                    }}
                  />
                </div>
                <div
                  role="group"
                  aria-label={`Filter ${app.name} tools`}
                  className="flex flex-wrap gap-0.5 rounded-lg border p-0.5"
                >
                  {toolFilters.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={filter === value}
                      className="cursor-pointer rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted/50 aria-pressed:bg-muted aria-pressed:text-foreground"
                      onClick={() => setFilter(value)}
                    >
                      {value} {counts[value]}
                    </button>
                  ))}
                </div>
              </div>
              {filtered.length ? (
                <ul className="max-h-80 divide-y overflow-y-auto">
                  {filtered.map((tool) => (
                    <li key={tool.name} className="flex items-start gap-4 py-3">
                      {onChange && (
                        <Checkbox
                          className="mt-0.5"
                          aria-label={`${app.name} · ${tool.name}`}
                          checked={enabled.has(tool.name)}
                          onCheckedChange={(checked) =>
                            onChange(changeToolSelection(enabled, tool.name, checked))
                          }
                        />
                      )}
                      <ToolInfo tool={tool} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">No matching tools.</p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function ConnectionAppConfig({
  appEntry,
  draft,
  options,
  issue,
  onChange,
}: {
  readonly appEntry: GatewayResourceApp;
  readonly draft: ConnectionAppDraft;
  readonly options: ReturnType<typeof buildAppRunTargetOptions>;
  readonly issue: string | undefined;
  readonly onChange: (next: ConnectionAppDraft) => void;
}) {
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

  const choiceCount = options.personalAccounts.length + Number(options.allowAppTarget);
  const showChoices = choiceCount > 1 || (choiceCount === 1 && draft.runsAs.length === 0);
  if (!issue && !showChoices) return null;
  return (
    <div className="space-y-1 px-3 pb-2.5 ps-10">
      {showChoices && (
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
              <span>
                {options.appTargetLabel}
                {options.personalAccounts.length > 0 ? (
                  <>
                    {" "}
                    <span className="text-muted-foreground">(shared)</span>
                  </>
                ) : null}
              </span>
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

      {issue ? (
        <p role="alert" className="text-xs text-destructive">
          {issue}
        </p>
      ) : null}
    </div>
  );
}

const connectionIcons = {
  details: SlidersHorizontalIcon,
  projects: FolderIcon,
  authorizations: ShieldCheckIcon,
  connect: PlugIcon,
} satisfies Record<ConnectionTab, typeof PlugIcon>;

function ConnectionEditor({
  page,
  onClose,
  workspace,
  target,
  clients,
  usableApps,
  accounts,
  onSaved,
  onRevoked,
  catalogIcons,
}: {
  readonly page?: {
    connections: readonly GatewayMcpConnection[];
    switchTo: (id: string | null) => void;
    tab: ConnectionTab;
    select: (tab: ConnectionTab) => void;
    create: () => void;
  };
  readonly onClose: () => void;
  readonly workspace: FideWorkspace;
  readonly target: GatewayMcpConnection | "full" | null;
  readonly clients: GatewayQueryView<ClientsData>;
  readonly usableApps: readonly GatewayResourceApp[];
  readonly accounts: readonly GatewayResourceAccount[];
  readonly onSaved: () => void;
  readonly onRevoked: () => void;
  readonly catalogIcons: ReadonlyMap<string, readonly GatewayAppIconData[]>;
}) {
  const workspacePublicId = workspace.publicId;
  const [editingConnection, setEditingConnection] = useState(target === "full" ? null : target);
  const connection = target === "full" ? "full" : editingConnection;
  const tab = page?.tab;
  const [appSearch, setAppSearch] = useToolsFilter("serverAppSearch", "");
  const panelRef = useRef<HTMLDivElement>(null);
  const projects = useProjectChanges(target === "full");
  const url = clients.data ? clients.data.gatewayOrigin + "/mcp" : null;
  const copyUrl = connection === "full" ? url : connection?.url;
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
  const toolControllersRef = useRef<Map<string, AbortController>>(new Map());

  const usableAppsById = new Map(usableApps.map((entry) => [entry.app.id, entry] as const));
  const draftAppsById = new Map(draft.apps.map((item) => [item.appId, item] as const));
  const unavailableSelectedApps = draft.apps.filter((item) => !usableAppsById.has(item.appId));

  const fetchToolsForApp = (appId: string) => {
    const controllers = toolControllersRef.current;
    if (controllers.has(appId)) return;
    const controller = new AbortController();
    controllers.set(appId, controller);
    void gatewayClient
      .listAppTools(workspacePublicId, appId, undefined, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const state: AppToolsState = result.ok
          ? { status: "loaded", items: result.data.items }
          : { status: "error", message: errorSummary(result.error) };
        setToolsByApp((prev) => new Map(prev).set(appId, state));
      });
  };
  const retryTools = (appId: string) => {
    toolControllersRef.current.delete(appId);
    setToolsByApp((prev) => new Map(prev).set(appId, { status: "loading" }));
    fetchToolsForApp(appId);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel outstanding catalog requests when the dialog closes
  useEffect(() => {
    const controllers = toolControllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, [toolControllersRef]);

  const validation = validateConnectionDraft(draft, usableAppsById, accounts);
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
  };

  const handleRemoveUnavailableApp = (appId: string) => {
    setSubmitError(null);
    setDraft((prev) => ({
      ...prev,
      apps: prev.apps.filter((item) => item.appId !== appId),
    }));
  };

  const busy = submitting || revoking;
  const permissionsChanged =
    editingConnection !== null &&
    JSON.stringify(draft) !== JSON.stringify(connectionToDraft(editingConnection));
  const allowClose = async () =>
    !busy &&
    (!(
      permissionsChanged ||
      projects.hasUnsaved ||
      (!connection &&
        (draft.name.trim() || draft.apps.length || draft.toolMode !== DEFAULT_TOOL_MODE))
    ) ||
      (await ensureLocalApi().dialogs.confirm("Discard unsaved server changes?", {
        initialFocus: "cancel",
      })));
  const projectsChanged = projects.pending.length > 0;
  const savePermissions = async () => {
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

    if (!result.ok) {
      setSubmitError(errorSummary(result.error));
      page?.select("details");
      return false;
    }

    toastManager.add({
      type: "success",
      title: editingConnection
        ? `Updated server "${trimmedName}"`
        : `Created server "${trimmedName}"`,
    });
    if (editingConnection) {
      setEditingConnection(result.data);
      setDraft(connectionToDraft(result.data));
    } else onClose();
    onSaved();
    return true;
  };

  const handleSubmit = async () => {
    if (busy) return;
    const saveForm = !connection || permissionsChanged;
    if (saveForm && !validation.valid) {
      setSubmitError(validation.formError ?? "Check the permissions for each selected app.");
      page?.select("details");
      return;
    }
    if (projectsChanged && (projects.unconfirmed || !url)) {
      page?.select("projects");
      return;
    }
    setSubmitting(true);
    try {
      const permissionsReady = !saveForm || (await savePermissions());
      if (permissionsReady && projectsChanged && !(await projects.submit()))
        page?.select("projects");
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not save changes",
        description: error instanceof Error ? error.message : "Try again.",
      });
    }
    setSubmitting(false);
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
    toastManager.add({
      type: "success",
      title: `Revoked "${editingConnection.name}"`,
    });
    setRevokeOpen(false);
    onClose();
    onRevoked();
  };

  const fullAccess = connection === "full";
  const appQuery = appSearch.trim().toLowerCase();
  const visibleApps = usableApps.filter(({ app }) => app.name.toLowerCase().includes(appQuery));
  const included = visibleApps.filter(({ app }) => fullAccess || draftAppsById.has(app.id));
  const excluded = visibleApps.filter(({ app }) => !fullAccess && !draftAppsById.has(app.id));
  const form = (
    <form
      inert={busy}
      noValidate
      id="gateway-connection-form"
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
    >
      {submitError ? (
        <p role="alert" className="text-xs text-destructive">
          {submitError}
        </p>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="gateway-connection-name">{fullAccess ? "Name" : "Name *"}</Label>
        <Input
          id="gateway-connection-name"
          size="sm"
          readOnly={fullAccess}
          required={!fullAccess}
          maxLength={80}
          placeholder="e.g. Read-only GitHub"
          value={fullAccess ? FULL_ACCESS_NAME : draft.name}
          onChange={(event) => {
            setSubmitError(null);
            setDraft((prev) => ({ ...prev, name: event.target.value }));
          }}
        />
      </div>

      {fullAccess ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Includes all current and future apps and tools you can use.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={projects.hasUnsaved}
            onClick={page?.create}
          >
            Create restricted server
          </Button>
        </div>
      ) : (
        <div className="@container space-y-2">
          <div>
            <h3 id="gateway-connection-tool-mode" className="text-sm font-medium">
              Tool discovery
            </h3>
            <p id="gateway-discovery-help" className="text-xs text-muted-foreground">
              How agents find tools in this server.
            </p>
          </div>
          <RadioGroup
            aria-labelledby="gateway-connection-tool-mode"
            aria-describedby="gateway-discovery-help"
            className="grid grid-cols-1 @min-[32rem]:grid-cols-2"
            disabled={busy}
            value={draft.toolMode}
            onValueChange={(value) => {
              const mode = TOOL_MODE_OPTIONS.find((option) => option.value === value);
              if (mode) setDraft((prev) => ({ ...prev, toolMode: mode.value }));
            }}
          >
            {TOOL_MODE_OPTIONS.map(({ value, label, description }) => {
              const Icon = discoveryIcons[value];
              return (
                <RadioPrimitive.Root
                  key={value}
                  value={value}
                  className="group flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2.5 text-start outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:border-info/60 data-checked:bg-info/5 data-disabled:cursor-default data-disabled:opacity-60"
                >
                  <span className="flex w-full flex-wrap items-center gap-1.5 text-sm font-medium">
                    <Icon
                      aria-hidden
                      className="size-4 text-muted-foreground group-data-checked:text-info"
                    />
                    {label}
                    {value === DEFAULT_TOOL_MODE && (
                      <Badge size="sm" variant="outline">
                        Recommended
                      </Badge>
                    )}
                    <RadioPrimitive.Indicator
                      aria-hidden
                      className="ms-auto grid size-4 place-items-center rounded-full bg-info text-white"
                    >
                      <CheckIcon className="size-3" strokeWidth={3} />
                    </RadioPrimitive.Indicator>
                  </span>
                  <span className="text-xs leading-4 text-muted-foreground">{description}</span>
                </RadioPrimitive.Root>
              );
            })}
          </RadioGroup>
        </div>
      )}

      <div className="space-y-2">
        {usableApps.length > 0 && (
          <Input
            size="sm"
            aria-label="Search apps"
            placeholder={`Search ${usableApps.length} apps…`}
            value={appSearch}
            onChange={(event) => setAppSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        )}
        {appQuery &&
          draft.apps.some(
            (item) =>
              validation.appIssues.has(item.appId) &&
              !visibleApps.some(({ app }) => app.id === item.appId),
          ) && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setAppSearch("")}>
              Clear search to review apps that need setup
            </Button>
          )}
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
                  <p className="text-xs text-destructive">{validation.appIssues.get(item.appId)}</p>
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
          <div className="space-y-4">
            {!visibleApps.length && (
              <p className="text-sm text-muted-foreground">No matching apps.</p>
            )}
            {included.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs text-muted-foreground">Can use · {included.length}</h3>
                {included.map((appEntry) => {
                  const { app } = appEntry;
                  const item = draftAppsById.get(app.id);
                  const options = buildAppRunTargetOptions(appEntry, accounts);
                  return (
                    <AppToolPermissions
                      key={app.id}
                      app={app}
                      account={connectionAccountLabel(options, item?.runsAs)}
                      scope={item?.tools ?? { kind: "all" }}
                      icon={<GatewayAppIcon source={resolveAppIcon(app, catalogIcons)} size="sm" />}
                      checkbox={
                        <Checkbox
                          aria-label={`Include ${app.name}`}
                          checked
                          disabled={fullAccess}
                          onCheckedChange={(checked) => handleToggleApp(appEntry, checked === true)}
                        />
                      }
                      state={toolsByApp.get(app.id)}
                      load={() => fetchToolsForApp(app.id)}
                      retry={() => retryTools(app.id)}
                      onChange={
                        item && !fullAccess
                          ? (tools) => handleUpdateAppDraft({ ...item, tools })
                          : undefined
                      }
                    >
                      {item && (
                        <ConnectionAppConfig
                          appEntry={appEntry}
                          draft={item}
                          options={options}
                          issue={validation.appIssues.get(app.id)}
                          onChange={handleUpdateAppDraft}
                        />
                      )}
                    </AppToolPermissions>
                  );
                })}
              </div>
            )}
            {excluded.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs text-muted-foreground">
                  Available to add · {excluded.length}
                </h3>
                <div className="divide-y rounded-lg border">
                  {excluded.map((entry) => (
                    <label
                      key={entry.app.id}
                      className="flex cursor-pointer items-center gap-2.5 px-3 py-3 text-sm font-medium"
                    >
                      <Checkbox
                        checked={false}
                        onCheckedChange={(checked) => handleToggleApp(entry, checked === true)}
                      />
                      <GatewayAppIcon source={resolveAppIcon(entry.app, catalogIcons)} size="sm" />
                      <AppName
                        name={entry.app.name}
                        account={connectionAccountLabel(buildAppRunTargetOptions(entry, accounts))}
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </form>
  );
  if (!connection || !page)
    return (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next)
            void allowClose().then((allowed) => {
              if (allowed) onClose();
            });
        }}
      >
        <DialogPopup className="max-w-2xl" showCloseButton={!submitting}>
          <DialogHeader>
            <DialogTitle>New workspace server</DialogTitle>
            <DialogDescription>
              Choose which apps, accounts, and tools this server can reach.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>{form}</DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" variant="outline" disabled={submitting} />}>
              Cancel
            </DialogClose>
            <Button
              size="sm"
              type="submit"
              form="gateway-connection-form"
              disabled={submitting || !validation.valid}
            >
              {submitting ? "Creating…" : "Create server"}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    );

  const selectSection = (section: ConnectionTab) => {
    panelRef.current?.scrollTo(0, 0);
    page.select(section);
  };

  const saveActions = (
    <div className="flex items-center gap-2">
      {(permissionsChanged || projects.hasUnsaved) && (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => {
            projects.discard();
            if (editingConnection) setDraft(connectionToDraft(editingConnection));
            setSubmitError(null);
          }}
        >
          Discard changes
        </Button>
      )}
      <Button
        size="sm"
        onClick={() => void handleSubmit()}
        disabled={
          busy ||
          (!projectsChanged && !permissionsChanged) ||
          (projects.unconfirmed && tab === "projects")
        }
      >
        {submitting
          ? projects.recovering
            ? "Reconnecting…"
            : "Saving…"
          : projects.retry && !permissionsChanged
            ? projects.retryRemoval
              ? "Retry"
              : "Retry sign-in"
            : "Save changes"}
      </Button>
    </div>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open)
          void allowClose().then((allowed) => {
            if (allowed) onClose();
          });
      }}
    >
      <ToolDetailPopup>
        <div className="flex min-h-0 flex-1 flex-col bg-background text-sm md:flex-row">
          <GatewayDialogSidebar
            beforeLeaveWorkspace={allowClose}
            onClose={onClose}
            busy={busy}
            name="Workspace server"
          >
            <nav
              aria-label="Workspace server settings"
              inert={busy}
              className="flex flex-wrap gap-1 px-3 md:flex-col md:flex-nowrap"
            >
              {(Object.keys(connectionTabs) as ConnectionTab[]).map((key) => {
                const Icon = connectionIcons[key];
                return (
                  <div
                    key={key}
                    className={
                      key === "authorizations" ? "grid md:mt-2 md:border-t md:pt-3" : "grid"
                    }
                  >
                    <DialogNavItem
                      active={tab === key}
                      icon={<Icon aria-hidden />}
                      label={connectionTabs[key]}
                      onSelect={() => selectSection(key)}
                    />
                  </div>
                );
              })}
            </nav>
          </GatewayDialogSidebar>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <GatewayDialogHeading
              kind="Workspace server"
              picker={
                <ToolPicker<{ id: string | null; name: string }>
                  kind="server"
                  current={
                    connection === "full" ? { id: null, name: FULL_ACCESS_NAME } : connection
                  }
                  items={[{ id: null, name: FULL_ACCESS_NAME }, ...page.connections]}
                  renderIcon={() => <PlugIcon aria-hidden className="size-4 shrink-0" />}
                  disabled={busy}
                  onSelect={({ id }) =>
                    void allowClose().then((allowed) => {
                      if (allowed) page.switchTo(id);
                    })
                  }
                />
              }
              section={connectionTabs[page.tab]}
              actions={saveActions}
              busy={busy}
            />
            <div
              className={
                tab === "projects"
                  ? "flex min-h-0 flex-1 flex-col px-5 py-4 md:px-8"
                  : "min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 md:px-8 md:pb-8"
              }
              ref={panelRef}
            >
              <div className={tab === "projects" ? "flex min-h-0 flex-1 flex-col gap-3" : "hidden"}>
                {url && (
                  <span className="text-xs text-muted-foreground">
                    Where can agents use this server?
                  </span>
                )}
                {url && clients.data ? (
                  <ManageProjects
                    clients={clients.data.clients}
                    connection={connection}
                    workspace={workspace}
                    url={url}
                    busy={busy}
                    changes={projects}
                  />
                ) : (
                  <>
                    {clients.error ? (
                      <p role="alert">{clients.error.message}</p>
                    ) : (
                      <ToolsLoading label="Loading projects" />
                    )}
                    {clients.error && <Button onClick={clients.refresh}>Retry</Button>}
                  </>
                )}
              </div>
              {tab === "authorizations" && (
                <GatewayConnectedClients
                  workspacePublicId={workspacePublicId}
                  query={clients}
                  target={
                    connection === "full"
                      ? { kind: "full" }
                      : { kind: "connection", id: connection.id }
                  }
                />
              )}
              <div className={tab === "details" ? "space-y-5" : "hidden"}>
                {form}
                {!fullAccess && (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    disabled={busy}
                    onClick={() => {
                      setRevokeError(null);
                      setRevokeOpen(true);
                    }}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    Revoke server
                  </Button>
                )}
              </div>
              {tab === "connect" && (
                <div className="space-y-4">
                  {copyUrl ? (
                    <>
                      {connection === "full" && (
                        <p className="text-sm text-muted-foreground">
                          Full access includes all current and future apps you can use.
                        </p>
                      )}
                      {permissionsChanged && (
                        <p className="text-sm">
                          This setup uses your saved permissions. Save changes to apply your edits.
                        </p>
                      )}
                      <Suspense fallback={<ToolsLoading label="Loading setup instructions" />}>
                        <ConnectGuide
                          endpoint={copyUrl}
                          workspace={workspace.name}
                          full={connection === "full"}
                          serverName={connectionServerName(
                            workspacePublicId,
                            connection === "full" ? null : connection.id,
                          )}
                          onProjects={() => selectSection("projects")}
                        />
                      </Suspense>
                    </>
                  ) : clients.error ? (
                    <>
                      <p role="alert">{clients.error.message}</p>
                      <Button onClick={clients.refresh}>Retry</Button>
                    </>
                  ) : (
                    <ToolsLoading label="Loading MCP URL" />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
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
                Every application using this server loses access on its next call. To revoke access
                for one application, open Authorizations.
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
                {revoking ? "Revoking…" : "Revoke server"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </ToolDetailPopup>
    </Dialog>
  );
}

function ConnectionRow({
  workspace,
  gatewayOrigin,
  originFailed,
  clients,
  clientsRefreshing,
  connection,
  apps,
  catalogIcons,
  summary,
  onOpen,
}: {
  workspace: FideWorkspace;
  gatewayOrigin: string | null;
  originFailed: boolean;
  clients: readonly GatewayConnectedClient[];
  clientsRefreshing: boolean;
  connection: GatewayMcpConnection | "full";
  apps: readonly GatewayApp[];
  catalogIcons: ReadonlyMap<string, readonly GatewayAppIconData[]>;
  summary: string;
  onOpen: (id: string | null) => void;
}) {
  const project = useSwitchProject();
  const name = connection === "full" ? FULL_ACCESS_NAME : connection.name;
  return (
    // The whole row opens the server, including its chips. Controls in the access cell do not.
    <div
      className={`${gatewayRow} relative cursor-pointer first:rounded-t-xl last:rounded-b-xl hover:bg-accent/50`}
      onClick={(event) => {
        const target = event.target as Element;
        if (event.currentTarget.contains(target) && !target.closest("[data-row-control]"))
          onOpen(connection === "full" ? null : connection.id);
      }}
    >
      <button
        type="button"
        aria-label={`Manage ${name}`}
        className="absolute inset-0 cursor-pointer rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{name}</span>
      </span>
      <span className="relative flex min-w-0 @max-[42rem]/gateway:row-start-2">
        {connection === "full" ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground" />
              }
            >
              All apps <span className="tabular-nums">{apps.length}</span>
            </TooltipTrigger>
            <TooltipPopup className="max-w-xs">
              <div>{summary}</div>
              <div>Apps you add later are included.</div>
            </TooltipPopup>
          </Tooltip>
        ) : (
          <AppIconStack apps={apps} catalogIcons={catalogIcons} summary={summary} label="Apps" />
        )}
      </span>
      <span
        data-row-control={project ? "" : undefined}
        className={`relative min-w-0 text-xs text-muted-foreground @max-[42rem]/gateway:row-start-3 @max-[42rem]/gateway:empty:hidden ${project ? "cursor-auto" : ""}`}
      >
        <ProjectAccess
          clients={clients}
          clientsRefreshing={clientsRefreshing}
          connection={connection}
          workspace={workspace}
          gatewayOrigin={gatewayOrigin}
          originFailed={originFailed}
        />
      </span>
      <ChevronRightIcon
        aria-hidden
        className="size-4 text-muted-foreground @max-[42rem]/gateway:col-start-2 @max-[42rem]/gateway:row-start-1 @max-[42rem]/gateway:row-span-2"
      />
    </div>
  );
}

export function GatewayConnectionsTab({ workspace }: { readonly workspace: FideWorkspace }) {
  return <WorkspaceConnections key={workspace.publicId} workspace={workspace} />;
}

function WorkspaceConnections({ workspace }: { readonly workspace: FideWorkspace }) {
  const query = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayConnectionsAtom(workspace.publicId),
  );
  const clients = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayConnectedClientsAtom(workspace.publicId),
  );
  const project = useSwitchProject();
  const [creating, setCreating] = useState(false);
  const hash = useLocation({ select: (location) => location.hash });
  const fromMcp = useLocation({ select: (location) => location.state.fideConnectionFromMcp });
  const route = connectionDetail(hash);
  const detail = route?.workspace === workspace.publicId ? route : null;
  const navigate = useNavigate();
  const show = (hash: string, replace = true) =>
    void navigate({
      hash,
      replace,
      search: true,
      state: fromMcp ? { fideConnectionFromMcp: true } : {},
      resetScroll: false,
      hashScrollIntoView: false,
    });
  const router = useRouter();
  const origin = useRef<string | null | undefined>(undefined);
  const openConnection = (id: string | null) => {
    origin.current = id;
    show(connectionHash(workspace.publicId, id), false);
  };
  const back = () => {
    if (detail && (fromMcp || origin.current === detail.id)) router.history.back();
    else show("");
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh sign-ins when focus returns after authorization in an external app
  useEffect(() => {
    const refresh = () => refreshGatewayConnectedClients(workspace.publicId);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [workspace.publicId]);

  const reload = () => {
    query.refresh();
    refreshGatewayConnectedClients(workspace.publicId);
  };

  const selector = (
    <div className="ms-2 flex min-w-0">
      <FideWorkspaceSelector disabled={detail !== null} />
    </div>
  );

  if (!query.data)
    return (
      <>
        {detail && (
          <ToolDetailDialog title="Workspace server" onClose={back}>
            {query.error ? (
              <GatewayErrorState
                title="Workspace servers"
                error={query.error}
                onRetry={reload}
                unauthenticatedNoun="workspace servers"
              />
            ) : (
              <ToolsLoading label="Loading server" />
            )}
          </ToolDetailDialog>
        )}
        {query.error ? (
          <GatewayErrorState
            title="Workspace servers"
            titleAction={selector}
            error={query.error}
            onRetry={reload}
            unauthenticatedNoun="workspace servers"
          />
        ) : (
          <SettingsSection title="Workspace servers" titleAction={selector}>
            <ToolsLoading label="Loading workspace servers" />
          </SettingsSection>
        )}
        <ToolsSettingsPanel key="local" />
      </>
    );
  const { connections, resources, catalog } = query.data;

  const usableApps = resources.apps.filter((entry) => entry.access.canUse);
  const appsById = new Map(resources.apps.map((entry) => [entry.app.id, entry] as const));
  const catalogIcons = catalogIconsByPackage(catalog);
  const fullApps = usableApps.map((entry) => entry.app);
  const gatewayOrigin = clients.data?.gatewayOrigin ?? null;
  const originFailed = Boolean(clients.error);
  const selected = detail
    ? detail.id === null
      ? "full"
      : connections.find((item) => item.id === detail.id)
    : undefined;
  const editorProps = {
    workspace,
    clients,
    usableApps,
    accounts: resources.accounts,
    onSaved: query.refresh,
    onRevoked: reload,
    catalogIcons,
  };
  return (
    <>
      <SettingsSection
        title="Workspace servers"
        titleAction={selector}
        description="Combine workspace apps and choose which projects can use them."
        headerAction={
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="outline"
                    aria-label={query.refreshing ? "Refreshing servers" : "Refresh servers"}
                    disabled={query.refreshing}
                    onClick={reload}
                  />
                }
              >
                <RefreshIcon refreshing={query.refreshing} />
              </TooltipTrigger>
              <TooltipPopup side="top">Refresh servers</TooltipPopup>
            </Tooltip>
            <Button
              size="sm"
              variant="outline"
              disabled={usableApps.length === 0}
              onClick={() => setCreating(true)}
            >
              <PlusIcon className="size-3.5" aria-hidden />
              Add server
            </Button>
          </div>
        }
      >
        {usableApps.length === 0 && (
          <p className="text-xs text-muted-foreground">
            Install an app from the Apps tab to create a server.
          </p>
        )}
        <GatewayTable kind="connections" lastLabel={project ? `Use in ${project.name}` : undefined}>
          <ConnectionRow
            workspace={workspace}
            gatewayOrigin={gatewayOrigin}
            originFailed={originFailed}
            clients={clients.data?.clients ?? []}
            clientsRefreshing={clients.refreshing}
            connection="full"
            apps={fullApps}
            catalogIcons={catalogIcons}
            summary={fullApps.map((app) => app.name).join(", ") || "No apps available yet."}
            onOpen={openConnection}
          />
          {connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              workspace={workspace}
              gatewayOrigin={gatewayOrigin}
              originFailed={originFailed}
              clients={clients.data?.clients ?? []}
              clientsRefreshing={clients.refreshing}
              connection={connection}
              apps={connection.policy.apps.flatMap((entry) => {
                const app = appsById.get(entry.app)?.app;
                return app ? [app] : [];
              })}
              catalogIcons={catalogIcons}
              summary={summarizeConnectionApps(connection, appsById)}
              onOpen={openConnection}
            />
          ))}
        </GatewayTable>
      </SettingsSection>
      <GatewayConnectedClients
        workspacePublicId={workspace.publicId}
        query={clients}
        target={{ kind: "other", ids: new Set(connections.map((c) => c.id)) }}
      />
      <ToolsSettingsPanel
        key="local"
        workspaceServers={
          gatewayOrigin
            ? {
                url: gatewayOrigin + "/mcp",
                names: [null, ...connections.map((c) => c.id)].map((id) =>
                  connectionServerName(workspace.publicId, id),
                ),
              }
            : undefined
        }
      />
      {creating && (
        <ConnectionEditor
          key={workspace.publicId}
          {...editorProps}
          target={null}
          onClose={() => setCreating(false)}
        />
      )}
      {!creating &&
        detail &&
        (selected ? (
          <ConnectionEditor
            {...editorProps}
            key={JSON.stringify([workspace.publicId, detail.id])}
            target={selected}
            onClose={back}
            page={{
              tab: detail.tab,
              connections,
              switchTo: (id) => {
                if (origin.current === detail.id) origin.current = id;
                show(connectionHash(workspace.publicId, id, detail.tab));
              },
              create: () => setCreating(true),
              select: (tab) => show(connectionHash(workspace.publicId, detail.id, tab)),
            }}
          />
        ) : (
          <ToolDetailDialog title="Workspace server" onClose={back}>
            This server is unavailable in the current workspace.
          </ToolDetailDialog>
        ))}
    </>
  );
}
