import type { FideWorkspace } from "@fide-work/auth";
import { ExternalLinkIcon, KeyRoundIcon, PlusIcon, Trash2Icon } from "lucide-react";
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
  areSecretFieldsComplete,
  buildSecretSubmissionFields,
  classifyGatewayAccounts,
  collectConnectTargets,
  deriveAccountStatus,
  formatAccountSubtitle,
  parseSecretFields,
  type GatewayAccountStatus,
  type GatewayConnectTarget,
} from "./gatewayAccounts.logic";
import { mergeResourceDirectories } from "./gatewayApps.logic";
import { gatewayClient, type GatewayError } from "./gatewayClient";
import type {
  GatewayAccountDetail,
  GatewayCatalogEntry,
  GatewayHostedAccountConnection,
  GatewayProviderAuthMethod,
  GatewayResourceDirectory,
} from "./gatewaySchemas";
import { GatewayErrorState, GatewayTabFrame } from "./GatewayTabFrame";
import {
  isSafeOAuthAuthorizationUrl,
  openBlankOAuthPopup,
  setOAuthPopupCookie,
  watchOAuthPopup,
} from "./gatewayOAuthPopup";

export interface GatewayOAuthStartRequest {
  readonly workspacePublicId: string;
  readonly connectionId: string;
  readonly method: string;
  readonly authorizationUrl: string;
  readonly redirectUri: string;
  readonly onCompleted: () => void;
}

export interface GatewayAccountsTabProps {
  /** Optional hook so Step 2c-2 can open OAuth in a managed popup with a callback return page. */
  readonly onStartOAuth?: (request: GatewayOAuthStartRequest) => void | Promise<void>;
}

interface AccountsLoadState {
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly resources: GatewayResourceDirectory | null;
  readonly catalog: readonly GatewayCatalogEntry[];
  readonly detailsById: ReadonlyMap<string, GatewayAccountDetail>;
  readonly error: GatewayError | null;
}

interface DisconnectTarget {
  readonly accountId: string;
  readonly label: string;
  readonly providerName: string;
}

function statusBadgeVariant(status: GatewayAccountStatus): "success" | "warning" | "outline" {
  switch (status.tone) {
    case "success":
      return "success";
    case "warning":
      return "warning";
    case "neutral":
      return "outline";
  }
}

function formatAuthMethodKind(
  methodName: string | undefined,
  authMap: Readonly<Record<string, GatewayProviderAuthMethod>> | undefined,
): string | null {
  if (!methodName) return null;
  const auth = authMap?.[methodName];
  if (auth?.type === "oauth2") return "OAuth";
  if (auth?.type === "secrets") return auth.label || "API key";
  return methodName;
}

function errorSummary(error: GatewayError): string {
  if (error.kind === "api_error" && error.description) {
    return error.title ? `${error.title}: ${error.description}` : error.description;
  }
  return error.message;
}

function ConnectAccountDialog({
  open,
  onOpenChange,
  workspacePublicId,
  targets,
  onConnected,
  onStartOAuth,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly targets: readonly GatewayConnectTarget[];
  readonly onConnected: () => void;
  readonly onStartOAuth?: GatewayAccountsTabProps["onStartOAuth"];
}) {
  const [selectedTarget, setSelectedTarget] = useState<GatewayConnectTarget | null>(null);
  const [connection, setConnection] = useState<GatewayHostedAccountConnection | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<string>("");
  const [accountLabel, setAccountLabel] = useState("");
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [startingTargetKey, setStartingTargetKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [oauthOpenedUrl, setOauthOpenedUrl] = useState<string | null>(null);
  const [oauthPopupBlocked, setOauthPopupBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedWorkspaceRef = useRef<string | null>(workspacePublicId);
  const stopPopupWatchRef = useRef<(() => void) | null>(null);

  const stopPopupWatch = () => {
    stopPopupWatchRef.current?.();
    stopPopupWatchRef.current = null;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispose OAuth popup polling timer and focus listeners on unmount or workspace switch
  useEffect(() => {
    mountedWorkspaceRef.current = workspacePublicId;
    return () => {
      mountedWorkspaceRef.current = null;
      stopPopupWatchRef.current?.();
      stopPopupWatchRef.current = null;
    };
  }, [workspacePublicId]);

  const resetDialogState = () => {
    stopPopupWatch();
    setSelectedTarget(null);
    setConnection(null);
    setSelectedMethod("");
    setAccountLabel("");
    setFieldValues({});
    setStartingTargetKey(null);
    setSubmitting(false);
    setOauthOpenedUrl(null);
    setOauthPopupBlocked(false);
    setError(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) resetDialogState();
    onOpenChange(nextOpen);
  };

  const handleSelectTarget = async (target: GatewayConnectTarget) => {
    if (startingTargetKey !== null) return;
    setStartingTargetKey(target.key);
    setError(null);
    setOauthOpenedUrl(null);
    const started = await gatewayClient.startAppAccountConnection(
      workspacePublicId,
      target.appId,
      target.scope,
      target.requirement,
    );
    if (!started.ok) {
      setStartingTargetKey(null);
      setError(errorSummary(started.error));
      return;
    }
    const fetched = await gatewayClient.getAccountConnection(workspacePublicId, started.data.id);
    setStartingTargetKey(null);
    if (!fetched.ok) {
      setError(errorSummary(fetched.error));
      return;
    }
    const methods = Object.keys(fetched.data.provider.definition.auth);
    setSelectedTarget(target);
    setConnection(fetched.data);
    setSelectedMethod(methods[0] ?? "");
    setAccountLabel("");
    setFieldValues({});
  };

  const authMethods = connection ? Object.entries(connection.provider.definition.auth) : [];
  const activeMethodEntry =
    authMethods.find(([name]) => name === selectedMethod) ?? authMethods[0] ?? null;
  const activeMethodName = activeMethodEntry?.[0] ?? "";
  const activeMethod = activeMethodEntry?.[1] ?? null;
  const secretSchema = activeMethod ? parseSecretFields(activeMethod) : null;
  const canSubmitSecrets =
    secretSchema !== null && areSecretFieldsComplete(secretSchema, fieldValues) && !submitting;

  const handleSubmitSecrets = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!connection || !secretSchema || !activeMethodName || submitting) return;
    setSubmitting(true);
    setError(null);
    const fields = buildSecretSubmissionFields(secretSchema, fieldValues);
    const trimmedLabel = accountLabel.trim();
    const result = await gatewayClient.submitAccountConnection(workspacePublicId, connection.id, {
      method: activeMethodName,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      fields,
    });
    // Clear secret values from component state immediately so credentials are never retained or re-displayed.
    setFieldValues({});
    setSubmitting(false);
    if (!result.ok) {
      setError(errorSummary(result.error));
      return;
    }
    toastManager.add({
      type: "success",
      title: `Connected ${connection.provider.definition.name}`,
    });
    resetDialogState();
    onOpenChange(false);
    onConnected();
  };

  const launchManagedOAuthPopup = (
    authorizationUrl: string,
    startedWorkspaceId: string,
    existingPopup?: ReturnType<typeof openBlankOAuthPopup>,
  ) => {
    if (!isSafeOAuthAuthorizationUrl(authorizationUrl)) {
      existingPopup?.close();
      setError("The gateway returned an unsupported sign-in URL.");
      return;
    }
    setOAuthPopupCookie();
    const popup = existingPopup ?? openBlankOAuthPopup();
    setOauthOpenedUrl(authorizationUrl);
    if (!popup) {
      setOauthPopupBlocked(true);
      return;
    }
    setOauthPopupBlocked(false);
    popup.location.href = authorizationUrl;
    popup.focus?.();
    stopPopupWatch();
    stopPopupWatchRef.current = watchOAuthPopup({
      popup,
      startedWorkspaceId,
      getActiveWorkspaceId: () => mountedWorkspaceRef.current,
      onFocusRefresh: () => {
        onConnected();
      },
      onPopupClosed: () => {
        resetDialogState();
        onOpenChange(false);
        onConnected();
      },
    });
  };

  const handleStartOAuth = async () => {
    if (!connection || !activeMethodName || submitting) return;
    const startedWorkspaceId = workspacePublicId;
    // Open the popup synchronously within the click handler so browsers do not block it.
    const preopenedPopup = onStartOAuth ? null : openBlankOAuthPopup();
    setSubmitting(true);
    setError(null);
    const trimmedLabel = accountLabel.trim();
    const result = await gatewayClient.startAccountConnectionOAuth(
      startedWorkspaceId,
      connection.id,
      {
        method: activeMethodName,
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
      },
    );
    setSubmitting(false);
    if (mountedWorkspaceRef.current !== startedWorkspaceId) {
      preopenedPopup?.close();
      return;
    }
    if (!result.ok) {
      preopenedPopup?.close();
      setError(errorSummary(result.error));
      return;
    }
    if (result.data.status === "completed") {
      preopenedPopup?.close();
      toastManager.add({
        type: "success",
        title: `Connected ${connection.provider.definition.name}`,
      });
      resetDialogState();
      onOpenChange(false);
      onConnected();
      return;
    }
    const authorizationUrl = result.data.authorizationUrl;
    if (onStartOAuth) {
      await onStartOAuth({
        workspacePublicId: startedWorkspaceId,
        connectionId: connection.id,
        method: activeMethodName,
        authorizationUrl,
        redirectUri: result.data.redirectUri,
        onCompleted: () => {
          if (mountedWorkspaceRef.current !== startedWorkspaceId) return;
          resetDialogState();
          onOpenChange(false);
          onConnected();
        },
      });
      return;
    }
    launchManagedOAuthPopup(authorizationUrl, startedWorkspaceId, preopenedPopup);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {connection
              ? `Connect ${connection.provider.definition.name}`
              : "Connect workspace account"}
          </DialogTitle>
          <DialogDescription>
            {connection && selectedTarget
              ? selectedTarget.scope === "app"
                ? `Links to ${selectedTarget.appName} (${selectedTarget.requirement}) for shared workspace use.`
                : `Connects a personal account for ${selectedTarget.appName}.`
              : "Choose an app account requirement to connect with an API key or OAuth."}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          {!connection ? (
            targets.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No installed workspace apps with account requirements are available to connect yet.
                Install an app from the Apps tab first.
              </p>
            ) : (
              <div className="space-y-2">
                {targets.map((target) => {
                  const busy = startingTargetKey === target.key;
                  return (
                    <div
                      key={target.key}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {target.providerName}
                          </span>
                          <Badge variant="outline" size="sm">
                            {target.scope === "app" ? "App-linked" : "Personal"}
                          </Badge>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {target.appName} · {target.requirement}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={startingTargetKey !== null}
                        onClick={() => void handleSelectTarget(target)}
                      >
                        {busy ? "Starting…" : "Connect"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="space-y-4">
              {authMethods.length > 1 ? (
                <div className="space-y-1.5">
                  <Label htmlFor="gateway-auth-method">Authentication method</Label>
                  <Select
                    value={activeMethodName}
                    onValueChange={(value) => {
                      if (typeof value === "string") {
                        setSelectedMethod(value);
                        setFieldValues({});
                        setOauthOpenedUrl(null);
                        setError(null);
                      }
                    }}
                  >
                    <SelectTrigger id="gateway-auth-method" size="sm">
                      <SelectValue>
                        {activeMethod?.type === "secrets"
                          ? activeMethod.label || activeMethodName
                          : activeMethod?.label || `OAuth (${activeMethodName})`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {authMethods.map(([name, method]) => (
                        <SelectItem key={name} value={name}>
                          {method.type === "secrets"
                            ? method.label || name
                            : method.label || `OAuth (${name})`}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="gateway-account-label">Account label (optional)</Label>
                <Input
                  id="gateway-account-label"
                  size="sm"
                  placeholder={`${connection.provider.definition.name} account`}
                  value={accountLabel}
                  onChange={(event) => setAccountLabel(event.target.value)}
                />
              </div>

              {activeMethod?.type === "secrets" ? (
                <form
                  id="gateway-secret-account-form"
                  className="space-y-3"
                  onSubmit={(event) => void handleSubmitSecrets(event)}
                >
                  {activeMethod.guide ? (
                    <p className="text-xs text-muted-foreground">{activeMethod.guide}</p>
                  ) : null}
                  {secretSchema && secretSchema.fields.length > 0 ? (
                    secretSchema.fields.map((field) => (
                      <div key={field.name} className="space-y-1.5">
                        <Label htmlFor={`gateway-field-${field.name}`}>
                          {field.label}
                          {field.required ? " *" : ""}
                        </Label>
                        {field.options ? (
                          <Select
                            value={fieldValues[field.name] ?? ""}
                            onValueChange={(value) => {
                              if (typeof value === "string") {
                                setFieldValues((prev) => ({ ...prev, [field.name]: value }));
                              }
                            }}
                          >
                            <SelectTrigger id={`gateway-field-${field.name}`} size="sm">
                              <SelectValue placeholder={`Select ${field.label.toLowerCase()}`} />
                            </SelectTrigger>
                            <SelectPopup>
                              {field.options.map((option) => (
                                <SelectItem key={option} value={option}>
                                  {option}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        ) : (
                          <Input
                            id={`gateway-field-${field.name}`}
                            size="sm"
                            type={
                              field.secret
                                ? "password"
                                : field.type === "number" || field.type === "integer"
                                  ? "number"
                                  : "text"
                            }
                            autoComplete="off"
                            required={field.required}
                            value={fieldValues[field.name] ?? ""}
                            onChange={(event) =>
                              setFieldValues((prev) => ({
                                ...prev,
                                [field.name]: event.target.value,
                              }))
                            }
                          />
                        )}
                        {field.description ? (
                          <p className="text-xs text-muted-foreground">{field.description}</p>
                        ) : null}
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      This authentication method does not declare any editable credential fields.
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Credentials are stored securely in the workspace gateway and are never shown
                    again after saving.
                  </p>
                </form>
              ) : activeMethod?.type === "oauth2" ? (
                <div className="space-y-3">
                  {activeMethod.clientGuide ? (
                    <p className="text-xs text-muted-foreground">{activeMethod.clientGuide}</p>
                  ) : null}
                  {oauthOpenedUrl ? (
                    <div className="space-y-2 rounded-lg border border-border p-3">
                      <p className="text-xs text-muted-foreground">
                        {oauthPopupBlocked
                          ? "Your browser blocked the sign-in popup. Open it below, and Accounts will refresh when you return."
                          : "Finish signing in in the popup window. It will close automatically and refresh your connected accounts."}
                      </p>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          onClick={() => {
                            resetDialogState();
                            onOpenChange(false);
                            onConnected();
                          }}
                        >
                          Done, refresh accounts
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            launchManagedOAuthPopup(oauthOpenedUrl, workspacePublicId)
                          }
                        >
                          {oauthPopupBlocked ? "Open sign-in window" : "Reopen sign-in"}
                          <ExternalLinkIcon className="size-3.5" aria-hidden />
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      disabled={submitting}
                      onClick={() => void handleStartOAuth()}
                    >
                      {submitting
                        ? "Starting sign-in…"
                        : `Continue with ${connection.provider.definition.name}`}
                      <ExternalLinkIcon className="size-3.5" aria-hidden />
                    </Button>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No supported authentication methods are available for this provider.
                </p>
              )}
            </div>
          )}
        </DialogPanel>

        <DialogFooter>
          {connection ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={submitting}
              onClick={() => {
                setConnection(null);
                setSelectedTarget(null);
                setFieldValues({});
                setOauthOpenedUrl(null);
                setError(null);
              }}
            >
              Back
            </Button>
          ) : null}
          <DialogClose render={<Button size="sm" variant="outline" disabled={submitting} />}>
            Cancel
          </DialogClose>
          {connection && activeMethod?.type === "secrets" ? (
            <Button
              size="sm"
              type="submit"
              form="gateway-secret-account-form"
              disabled={!canSubmitSecrets}
            >
              <KeyRoundIcon className="size-3.5" aria-hidden />
              {submitting ? "Connecting…" : "Save account"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

async function loadGatewayAccounts(
  workspacePublicId: string,
  signal: AbortSignal,
): Promise<AccountsLoadState | null> {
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
      detailsById: new Map(),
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
      detailsById: new Map(),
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
      detailsById: new Map(),
      error: catalogResult.error,
    };
  }

  const resources = managedResult.ok
    ? mergeResourceDirectories(availableResult.data, managedResult.data)
    : availableResult.data;

  const detailEntries = await Promise.all(
    resources.accounts.map(async (entry) => {
      const detail = await gatewayClient.getAccount(workspacePublicId, entry.account.id, {
        signal,
      });
      return detail.ok ? ([entry.account.id, detail.data] as const) : null;
    }),
  );
  if (signal.aborted) return null;

  const detailsById = new Map<string, GatewayAccountDetail>(
    detailEntries.filter((item): item is readonly [string, GatewayAccountDetail] => item !== null),
  );

  return {
    loading: false,
    refreshing: false,
    resources,
    catalog: catalogResult.ok ? catalogResult.data : [],
    detailsById,
    error: null,
  };
}

function GatewayAccountsContent({
  workspace,
  onStartOAuth,
}: {
  readonly workspace: FideWorkspace;
  readonly onStartOAuth?: GatewayAccountsTabProps["onStartOAuth"];
}) {
  const [state, setState] = useState<AccountsLoadState>({
    loading: true,
    refreshing: false,
    resources: null,
    catalog: [],
    detailsById: new Map(),
    error: null,
  });
  const [connectOpen, setConnectOpen] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<DisconnectTarget | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const activeFetchRef = useRef<AbortController | null>(null);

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
    void loadGatewayAccounts(workspace.publicId, controller.signal).then((next) => {
      if (next !== null) setState(next);
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads workspace accounts, catalog, and per-account permissions from the gateway HTTP API
  useEffect(() => {
    const controller = new AbortController();
    activeFetchRef.current = controller;
    void loadGatewayAccounts(workspace.publicId, controller.signal).then((next) => {
      if (next !== null) setState(next);
    });
    return () => {
      controller.abort();
      if (activeFetchRef.current === controller) {
        activeFetchRef.current = null;
      }
    };
  }, [workspace.publicId]);

  const handleConfirmDisconnect = async () => {
    if (!disconnectTarget || disconnecting) return;
    setDisconnecting(true);
    setDisconnectError(null);
    const result = await gatewayClient.disconnectAccount(
      workspace.publicId,
      disconnectTarget.accountId,
    );
    setDisconnecting(false);
    if (!result.ok) {
      const message = errorSummary(result.error);
      setDisconnectError(message);
      toastManager.add({
        type: "error",
        title: "Could not disconnect account",
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: `Disconnected ${disconnectTarget.label}`,
    });
    setDisconnectTarget(null);
    setDisconnectError(null);
    reload();
  };

  if (state.loading && state.resources === null) {
    return (
      <SettingsSection title="Accounts">
        <SettingsRow title="Loading workspace accounts…" />
      </SettingsSection>
    );
  }

  if (state.error !== null) {
    return (
      <GatewayErrorState
        title="Accounts"
        error={state.error}
        onRetry={reload}
        unauthenticatedNoun="workspace accounts"
      />
    );
  }

  const resources = state.resources;
  if (!resources) return null;

  const classified = classifyGatewayAccounts(resources);
  const connectTargets = collectConnectTargets(resources.apps);
  const isEmpty = classified.personal.length === 0 && classified.appLinked.length === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-end gap-2 px-3 sm:px-4">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                aria-label={state.refreshing ? "Refreshing accounts" : "Refresh accounts"}
                disabled={state.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={state.refreshing} />
          </TooltipTrigger>
          <TooltipPopup side="top">Refresh accounts</TooltipPopup>
        </Tooltip>
        <Button
          size="sm"
          variant="outline"
          disabled={connectTargets.length === 0}
          onClick={() => setConnectOpen(true)}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          Connect account
        </Button>
      </div>

      {isEmpty ? (
        <SettingsSection title="Accounts">
          <SettingsRow
            title="No accounts connected yet. Connect an API key or OAuth account to use with workspace apps."
            description={
              connectTargets.length > 0
                ? "Choose an installed app requirement to add a personal or shared account."
                : state.catalog.length > 0
                  ? `Install an app from the Apps tab (${state.catalog.length} catalog apps available) to connect an account.`
                  : "Install an app from the Apps tab to connect an account."
            }
            control={
              connectTargets.length > 0 ? (
                <Button size="sm" onClick={() => setConnectOpen(true)}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  Connect account
                </Button>
              ) : null
            }
          />
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            title="Personal accounts"
            description="Owned by you for personal use across workspace apps."
          >
            {classified.personal.length === 0 ? (
              <SettingsRow
                title="No personal accounts"
                description="Connect a personal API key or OAuth account for apps that use your own credentials."
              />
            ) : (
              classified.personal.map((item) => {
                const detail = state.detailsById.get(item.account.id);
                const health = detail?.health ?? item.health;
                const status = deriveAccountStatus(health);
                const subtitle = formatAccountSubtitle(health);
                const authKind = formatAuthMethodKind(
                  item.account.method,
                  item.provider.definition.auth,
                );
                const canManage = detail?.canManage === true;
                const metaParts = [
                  subtitle,
                  authKind,
                  item.usedByApps.length > 0
                    ? `Used by ${item.usedByApps.map((app) => app.appName).join(", ")}`
                    : null,
                ].filter((part): part is string => Boolean(part));

                return (
                  <SettingsRow
                    key={item.account.id}
                    title={
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span>{item.account.label || item.provider.definition.name}</span>
                        <Badge variant="outline" size="sm">
                          {item.provider.definition.name}
                        </Badge>
                        <Badge variant={statusBadgeVariant(status)} size="sm">
                          {status.label}
                        </Badge>
                      </span>
                    }
                    description={
                      [...metaParts, status.detail].filter(Boolean).join(" · ") || undefined
                    }
                    control={
                      canManage ? (
                        <Button
                          size="sm"
                          variant="ghost-muted"
                          onClick={() => {
                            setDisconnectError(null);
                            setDisconnectTarget({
                              accountId: item.account.id,
                              label: item.account.label || item.provider.definition.name,
                              providerName: item.provider.definition.name,
                            });
                          }}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                          Disconnect
                        </Button>
                      ) : null
                    }
                  />
                );
              })
            )}
          </SettingsSection>

          <SettingsSection
            title="App-linked accounts"
            description="Accounts bound to an app for shared workspace use."
          >
            {classified.appLinked.length === 0 ? (
              <SettingsRow
                title="No app-linked accounts"
                description="Shared accounts linked to workspace apps appear here."
              />
            ) : (
              classified.appLinked.map((item) => {
                const detail = state.detailsById.get(item.accountId);
                const health = detail?.health ?? item.health;
                const status = deriveAccountStatus(health);
                const subtitle = formatAccountSubtitle(health);
                const authKind = formatAuthMethodKind(
                  item.method,
                  detail?.provider.definition.auth,
                );
                const canManage = detail?.canManage === true;
                const linkedSummary = `Linked to ${item.linkedApps
                  .map((app) =>
                    app.requirement ? `${app.appName} (${app.requirement})` : app.appName,
                  )
                  .join(", ")}`;
                const metaParts = [linkedSummary, subtitle, authKind, status.detail].filter(
                  (part): part is string => Boolean(part),
                );

                return (
                  <SettingsRow
                    key={item.accountId}
                    title={
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span>{item.label}</span>
                        <Badge variant="outline" size="sm">
                          {item.providerName}
                        </Badge>
                        <Badge variant={statusBadgeVariant(status)} size="sm">
                          {status.label}
                        </Badge>
                      </span>
                    }
                    description={metaParts.join(" · ")}
                    control={
                      canManage ? (
                        <Button
                          size="sm"
                          variant="ghost-muted"
                          onClick={() => {
                            setDisconnectError(null);
                            setDisconnectTarget({
                              accountId: item.accountId,
                              label: item.label,
                              providerName: item.providerName,
                            });
                          }}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                          Disconnect
                        </Button>
                      ) : null
                    }
                  />
                );
              })
            )}
          </SettingsSection>
        </>
      )}

      <ConnectAccountDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        workspacePublicId={workspace.publicId}
        targets={connectTargets}
        onConnected={reload}
        onStartOAuth={onStartOAuth}
      />

      <AlertDialog
        open={disconnectTarget !== null}
        onOpenChange={(open) => {
          if (!open && !disconnecting) {
            setDisconnectTarget(null);
            setDisconnectError(null);
          }
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {disconnectTarget?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the saved {disconnectTarget?.providerName} credentials from{" "}
              {workspace.name}. Apps or connections using this account will stop working until
              another account is linked.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {disconnectError ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {disconnectError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={disconnecting} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={disconnecting}
              onClick={() => void handleConfirmDisconnect()}
            >
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

export function GatewayAccountsTab({ onStartOAuth }: GatewayAccountsTabProps = {}) {
  return (
    <GatewayTabFrame title="Accounts" tabHash="accounts">
      {(workspace) => (
        <GatewayAccountsContent
          key={workspace.publicId}
          workspace={workspace}
          onStartOAuth={onStartOAuth}
        />
      )}
    </GatewayTabFrame>
  );
}
