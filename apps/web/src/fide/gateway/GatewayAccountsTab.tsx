import { Var, useMessages, useGT, T } from "gt-react";
import { ensureLocalApi } from "~/localApi";
import { useGatewayAtoms } from "./gatewayQueries";
import type { FideWorkspace } from "../workspaceApi";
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
  collectBlockedConnectTargets,
  collectConnectTargets,
  deriveAccountStatus,
  formatAccountSubtitle,
  parseSecretFields,
  type GatewayAccountStatus,
  type GatewayBlockedConnectTarget,
  type GatewayConnectTarget,
} from "./gatewayAccounts.logic";
import { GatewayAppIcon } from "./GatewayAppIcon";
import { catalogIconsByPackage, resolveAppIcon } from "./gatewayAppIcon.logic";
import { gatewayClient, type GatewayError } from "./gatewayClient";
import { useGatewayQuery } from "./gatewayQueries";
import type { GatewayHostedAccountConnection, GatewayProviderAuthMethod } from "./gatewaySchemas";
import { GatewayErrorState } from "./GatewayErrorState";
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
  onOpenChange,
  workspacePublicId,
  targets,
  blockedTargets,
  onConnected,
  onOpenAppsTab,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly targets: readonly GatewayConnectTarget[];
  readonly blockedTargets: readonly GatewayBlockedConnectTarget[];
  readonly onConnected: () => void;
  readonly onOpenAppsTab?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [selectedTarget, setSelectedTarget] = useState<GatewayConnectTarget | null>(null);
  const [connection, setConnection] = useState<GatewayHostedAccountConnection | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<string>("");
  const [accountLabel, setAccountLabel] = useState("");
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [startingTargetKey, setStartingTargetKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [oauthOpenedUrl, setOauthOpenedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedWorkspaceRef = useRef<string | null>(workspacePublicId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ignore consent responses after a workspace change
  useEffect(() => {
    mountedWorkspaceRef.current = workspacePublicId;
    return () => {
      mountedWorkspaceRef.current = null;
    };
  }, [workspacePublicId]);

  const resetDialogState = () => {
    setSelectedTarget(null);
    setConnection(null);
    setSelectedMethod("");
    setAccountLabel("");
    setFieldValues({});
    setStartingTargetKey(null);
    setSubmitting(false);
    setOauthOpenedUrl(null);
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
      title: gt`Connected ${{ value1: connection.provider.definition.name }}`,
    });
    resetDialogState();
    onOpenChange(false);
    onConnected();
  };

  const openConsent = async (url: string) => {
    const parsed = URL.canParse(url) ? new URL(url) : null;
    if (parsed?.protocol !== "https:" || parsed.username || parsed.password) {
      setError(gt`Could not open the provider sign-in page.`);
      return;
    }
    try {
      await ensureLocalApi().shell.openExternal(parsed.href);
      setOauthOpenedUrl(url);
    } catch {
      setError(gt`Could not open the provider sign-in page.`);
    }
  };

  const handleStartOAuth = async () => {
    if (!connection || !activeMethodName || submitting) return;
    const startedWorkspaceId = workspacePublicId;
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
      return;
    }
    if (!result.ok) {
      setError(errorSummary(result.error));
      return;
    }
    if (result.data.status === "completed") {
      toastManager.add({
        type: "success",
        title: gt`Connected ${{ value1: connection.provider.definition.name }}`,
      });
      resetDialogState();
      onOpenChange(false);
      onConnected();
      return;
    }
    const authorizationUrl = result.data.authorizationUrl;
    await openConsent(authorizationUrl);
  };

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {connection
              ? gt`Connect ${{ value1: connection.provider.definition.name }}`
              : gt`Connect account`}
          </DialogTitle>
          <DialogDescription>
            {connection && selectedTarget
              ? selectedTarget.scope === "app"
                ? gt`Shared account for ${{ value1: selectedTarget.appName }} (${{ value2: selectedTarget.requirement }}). Everyone who can use this app will use these credentials.`
                : gt`Personal account for ${{ value1: selectedTarget.appName }}. Only you can use these credentials.`
              : gt`Choose an app account requirement to connect with an API key or OAuth.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          {!connection ? (
            targets.length === 0 && blockedTargets.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>
                  No installed workspace apps with account requirements are available to connect
                  yet. Install an app from the Apps tab first.
                </T>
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
                            {target.scope === "app" ? gt`Shared` : gt`Personal`}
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
                        {busy ? gt`Starting…` : gt`Connect`}
                      </Button>
                    </div>
                  );
                })}
                {blockedTargets.map((target) => (
                  <div
                    key={target.key}
                    className="flex items-start justify-between gap-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-muted-foreground">
                          {target.providerName}
                        </span>
                        <Badge variant="outline" size="sm">
                          <T>Personal</T>
                        </Badge>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {target.appName} · {target.requirement}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        <T>
                          You can manage this app, but need access to connect your own account.
                          Share it with Everyone or a group you&apos;re in.
                        </T>
                      </p>
                    </div>
                    {onOpenAppsTab ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => {
                          resetDialogState();
                          onOpenChange(false);
                          onOpenAppsTab();
                        }}
                      >
                        <T>Manage access</T>
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className="space-y-4">
              {authMethods.length > 1 ? (
                <div className="space-y-1.5">
                  <Label htmlFor="gateway-auth-method">
                    <T>Authentication method</T>
                  </Label>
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
                          : activeMethod?.label || gt`OAuth (${{ activeMethodName }})`}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {authMethods.map(([name, method]) => (
                        <SelectItem key={name} value={name}>
                          {method.type === "secrets"
                            ? method.label || name
                            : method.label || gt`OAuth (${{ name }})`}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="gateway-account-label">
                  <T>Account label (optional)</T>
                </Label>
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
                              <SelectValue
                                placeholder={gt`Select ${{ value1: field.label.toLowerCase() }}`}
                              />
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
                      <T>
                        This authentication method does not declare any editable credential fields.
                      </T>
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Credentials are stored securely in the workspace gateway and are never shown
                      again after saving.
                    </T>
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
                        <T>
                          Finish signing in with the same Fide account in your browser, then refresh
                          accounts here.
                        </T>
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
                          <T>Done, refresh accounts</T>
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void openConsent(oauthOpenedUrl)}
                        >
                          <T>Reopen sign-in</T>
                          <ExternalLinkIcon className="size-3.5" aria-hidden />
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button size="sm" disabled={submitting} onClick={() => void handleStartOAuth()}>
                      {submitting
                        ? gt`Starting sign-in…`
                        : gt`Continue with ${{ value1: connection.provider.definition.name }}`}
                      <ExternalLinkIcon className="size-3.5" aria-hidden />
                    </Button>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>No supported authentication methods are available for this provider.</T>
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
              <T>Back</T>
            </Button>
          ) : null}
          <DialogClose render={<Button size="sm" variant="outline" disabled={submitting} />}>
            <T>Cancel</T>
          </DialogClose>
          {connection && activeMethod?.type === "secrets" ? (
            <Button
              size="sm"
              type="submit"
              form="gateway-secret-account-form"
              disabled={!canSubmitSecrets}
            >
              <KeyRoundIcon className="size-3.5" aria-hidden />
              {submitting ? gt`Connecting…` : gt`Save account`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function GatewayAccountsTab({
  workspace,
  onOpenAppsTab,
}: {
  readonly workspace: FideWorkspace;
  readonly onOpenAppsTab?: (() => void) | undefined;
}) {
  const m = useMessages();
  const gt = useGT();
  const query = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayAccountsAtom(workspace.publicId),
  );
  const [connectOpen, setConnectOpen] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<DisconnectTarget | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  const reload = query.refresh;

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
        title: gt`Could not disconnect account`,
        description: message,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Disconnected ${{ value1: disconnectTarget.label }}`,
    });
    setDisconnectTarget(null);
    setDisconnectError(null);
    reload();
  };

  if (query.loading) {
    return (
      <SettingsSection title={gt`Accounts`}>
        <SettingsRow title={gt`Loading workspace accounts…`} />
      </SettingsSection>
    );
  }

  if (query.error !== null) {
    return (
      <GatewayErrorState
        title={gt`Accounts`}
        error={query.error}
        onRetry={reload}
        unauthenticatedNoun="workspace accounts"
      />
    );
  }

  if (query.data === null) return null;
  const { resources, catalog, detailsById } = query.data;

  const classified = classifyGatewayAccounts(resources);
  const catalogIcons = catalogIconsByPackage(catalog);
  const appsById = new Map(resources.apps.map((entry) => [entry.app.id, entry.app] as const));
  const connectTargets = collectConnectTargets(resources.apps);
  const blockedTargets = collectBlockedConnectTargets(resources.apps);
  const hasConnectDialogItems = connectTargets.length > 0 || blockedTargets.length > 0;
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
                aria-label={query.refreshing ? gt`Refreshing accounts` : gt`Refresh accounts`}
                disabled={query.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={query.refreshing} />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <T>Refresh accounts</T>
          </TooltipPopup>
        </Tooltip>
        <Button
          size="sm"
          variant="outline"
          disabled={!hasConnectDialogItems}
          onClick={() => setConnectOpen(true)}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          <T>Connect account</T>
        </Button>
      </div>

      {isEmpty ? (
        <SettingsSection title={gt`Accounts`}>
          <SettingsRow
            title={gt`No accounts connected yet. Connect an API key or OAuth account to use with workspace apps.`}
            description={
              connectTargets.length > 0
                ? gt`Choose an installed app requirement to add a personal or shared account.`
                : blockedTargets.length > 0
                  ? gt`Some installed apps need access before you can connect your own personal account.`
                  : catalog.length > 0
                    ? gt`Install an app from the Apps tab (${{ value1: catalog.length }} catalog apps available) to connect an account.`
                    : gt`Install an app from the Apps tab to connect an account.`
            }
            control={
              hasConnectDialogItems ? (
                <Button size="sm" onClick={() => setConnectOpen(true)}>
                  <PlusIcon className="size-3.5" aria-hidden />
                  <T>Connect account</T>
                </Button>
              ) : null
            }
          />
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            title={gt`Personal accounts`}
            description={gt`Only you can use these credentials.`}
          >
            {classified.personal.length === 0 ? (
              <SettingsRow
                title={gt`No personal accounts`}
                description={gt`Connect a personal API key or OAuth account for apps that use your own credentials.`}
              />
            ) : (
              classified.personal.map((item) => {
                const detail = detailsById.get(item.account.id);
                const health = detail?.health ?? item.health;
                const status = deriveAccountStatus(health, m);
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
                          <T>Disconnect</T>
                        </Button>
                      ) : null
                    }
                  />
                );
              })
            )}
          </SettingsSection>

          <SettingsSection
            title={gt`Shared app accounts`}
            description={gt`Bound to an app and shared with everyone who can use it.`}
          >
            {classified.appLinked.length === 0 ? (
              <SettingsRow
                title={gt`No shared app accounts`}
                description={gt`Shared accounts bound to workspace apps appear here.`}
              />
            ) : (
              classified.appLinked.map((item) => {
                const detail = detailsById.get(item.accountId);
                const health = detail?.health ?? item.health;
                const status = deriveAccountStatus(health, m);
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
                        {item.linkedApps.flatMap((usage) => {
                          const app = appsById.get(usage.appId);
                          return app === undefined
                            ? []
                            : [
                                <GatewayAppIcon
                                  key={`${usage.appId}:${usage.requirement ?? ""}`}
                                  source={resolveAppIcon(app, catalogIcons)}
                                  size="sm"
                                />,
                              ];
                        })}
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
                          <T>Disconnect</T>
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

      {connectOpen ? (
        <ConnectAccountDialog
          onOpenChange={setConnectOpen}
          workspacePublicId={workspace.publicId}
          targets={connectTargets}
          blockedTargets={blockedTargets}
          onConnected={reload}
          onOpenAppsTab={onOpenAppsTab}
        />
      ) : null}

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
            <AlertDialogTitle>
              <T>
                Disconnect <Var>{disconnectTarget?.label}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This removes the saved <Var>{disconnectTarget?.providerName}</Var> credentials from{" "}
                <Var>{workspace.name}</Var>. Apps or connections using this account will stop
                working until another account is linked.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {disconnectError ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {disconnectError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={disconnecting} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={disconnecting}
              onClick={() => void handleConfirmDisconnect()}
            >
              {disconnecting ? gt`Disconnecting…` : gt`Disconnect`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
