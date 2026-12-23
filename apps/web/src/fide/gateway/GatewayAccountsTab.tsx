import { GatewayAccountDialog } from "./GatewayAccountDialog";
import { ToolsLoading } from "../ToolsLoading";
import { GatewayTable, gatewayRow } from "./GatewayTable";
import { useStableCallback } from "~/hooks/useStableCallback";
import { ensureLocalApi } from "~/localApi";
import { useGatewayAtoms } from "./gatewayQueries";
import type { FideWorkspace } from "../workspaceApi";
import { ExternalLinkIcon, KeyRoundIcon, PlusIcon, ChevronRightIcon } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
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
  type AccountRow,
  accountListLabel,
  displayAccountLabel,
  parseSecretFields,
  sameName,
  type GatewayAccountStatus,
  type GatewayBlockedConnectTarget,
  type GatewayConnectTarget,
} from "./gatewayAccounts.logic";
import { AppIconStack } from "./GatewayAppIcon";
import { catalogIconsByPackage } from "./gatewayAppIcon.logic";
import { gatewayClient, type GatewayError } from "./gatewayClient";
import { useGatewayQuery } from "./gatewayQueries";
import type { GatewayAccountDetail, GatewayHostedAccountConnection } from "./gatewaySchemas";
import { GatewayErrorState } from "./GatewayErrorState";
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

function errorSummary(error: GatewayError): string {
  if (error.kind === "api_error" && error.description) {
    return error.title ? `${error.title}: ${error.description}` : error.description;
  }
  return error.message;
}

export function ConnectAccountDialog({
  replace,
  onOpenChange,
  workspacePublicId,
  targets,
  blockedTargets,
  onConnected,
  onOpenAppsTab,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly workspacePublicId: string;
  readonly replace?: { id: string; label: string; method: string } | undefined;
  readonly targets: readonly GatewayConnectTarget[];
  readonly blockedTargets: readonly GatewayBlockedConnectTarget[];
  readonly onConnected: () => void;
  readonly onOpenAppsTab?: (() => void) | undefined;
}) {
  // With one possible account there is nothing to choose, so start connecting it right away.
  const [onlyTarget] = useState(() =>
    targets.length === 1 && blockedTargets.length === 0 ? targets[0] : undefined,
  );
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
      replace ? { account: replace.id } : {},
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
    setSelectedMethod(replace?.method ?? methods[0] ?? "");
    setAccountLabel("");
    setFieldValues({});
  };

  const startedRef = useRef(false);
  const startOnlyTarget = useStableCallback(() => {
    if (!onlyTarget || startedRef.current) return;
    startedRef.current = true;
    void handleSelectTarget(onlyTarget);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the dialog starts one server-side connection when there is no choice to make
  useEffect(() => {
    startOnlyTarget();
  }, [startOnlyTarget]);

  const authMethods = connection
    ? Object.entries(connection.provider.definition.auth).filter(
        ([method]) => !replace || method === replace.method,
      )
    : [];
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

  const openConsent = async (url: string) => {
    const parsed = URL.canParse(url) ? new URL(url) : null;
    if (parsed?.protocol !== "https:" || parsed.username || parsed.password) {
      setError("Could not open the provider sign-in page.");
      return;
    }
    try {
      await ensureLocalApi().shell.openExternal(parsed.href);
      setOauthOpenedUrl(url);
    } catch {
      setError("Could not open the provider sign-in page.");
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
        title: `Connected ${connection.provider.definition.name}`,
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
            {replace
              ? `Reconnect ${displayAccountLabel(replace.label)}`
              : connection
                ? `Connect ${connection.provider.definition.name}`
                : onlyTarget
                  ? `Connect ${onlyTarget.providerName}`
                  : "Connect account"}
          </DialogTitle>
          <DialogDescription>
            {replace
              ? "Replace this account’s credentials everywhere it is linked. Existing links will stay in place."
              : connection && selectedTarget
                ? selectedTarget.scope === "app"
                  ? `Shared account for ${selectedTarget.appName} (${selectedTarget.requirement}). Anyone who can use the app uses this account through it.`
                  : `Personal account for ${selectedTarget.appName}. Used only when you or your agents run the app.`
                : onlyTarget
                  ? "Connect with an API key or by signing in."
                  : "Choose which account to connect."}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          {!connection ? (
            onlyTarget && !error ? (
              <ToolsLoading label={`Connecting ${onlyTarget.providerName}`} />
            ) : targets.length === 0 && blockedTargets.length === 0 ? (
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
                            {target.scope === "app" ? "Shared" : "Personal"}
                          </Badge>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          For {target.appName}
                          {!sameName(target.requirement, target.providerName) &&
                            ` · ${target.requirement}`}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={startingTargetKey !== null}
                        onClick={() => void handleSelectTarget(target)}
                      >
                        {busy ? "Starting…" : replace ? "Reconnect" : "Connect"}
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
                          Personal
                        </Badge>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        For {target.appName}
                        {!sameName(target.requirement, target.providerName) &&
                          ` · ${target.requirement}`}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        You can manage this app, but need access to connect your own account. Share
                        it with Everyone or a group you&apos;re in.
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
                        Manage access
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

              {!replace && (
                <div className="space-y-1.5">
                  <Label htmlFor="gateway-account-label">Account name (optional)</Label>
                  <Input
                    id="gateway-account-label"
                    size="sm"
                    placeholder={`${connection.provider.definition.name} account`}
                    value={accountLabel}
                    onChange={(event) => setAccountLabel(event.target.value)}
                  />
                </div>
              )}
              {!activeMethod && <p role="alert">This sign-in method is no longer available.</p>}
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
                        Finish signing in with the same Fide account in your browser, then refresh
                        accounts here.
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
                          onClick={() => void openConsent(oauthOpenedUrl)}
                        >
                          Reopen sign-in
                          <ExternalLinkIcon className="size-3.5" aria-hidden />
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button size="sm" disabled={submitting} onClick={() => void handleStartOAuth()}>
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
          {connection && !onlyTarget ? (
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

export function GatewayAccountsTab({
  workspace,
  onOpenAppsTab,
}: {
  readonly workspace: FideWorkspace;
  readonly onOpenAppsTab?: (() => void) | undefined;
}) {
  const query = useGatewayQuery(
    workspace.publicId,
    useGatewayAtoms().gatewayAccountsAtom(workspace.publicId),
  );
  const [replacement, setReplacement] = useState<GatewayAccountDetail["account"] | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const reload = query.refresh;
  if (query.loading) {
    return (
      <SettingsSection title="Accounts">
        <ToolsLoading label="Loading workspace accounts" />
      </SettingsSection>
    );
  }

  if (query.error !== null) {
    return (
      <GatewayErrorState
        title="Accounts"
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
  const accountRow = ({
    accountId: id,
    label,
    providerName,
    health,
    linkedApps: apps,
  }: AccountRow) => {
    const name = accountListLabel(label, providerName);
    const status = deriveAccountStatus(detailsById.get(id)?.health ?? health);
    const summary = apps.map((app) => app.name).join(", ") || "No linked apps";
    return (
      <button
        type="button"
        key={id}
        className={`${gatewayRow} w-full cursor-pointer text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
        onClick={() => setAccountId(id)}
      >
        <span className="min-w-0 truncate text-sm font-medium">{name}</span>
        <span className="flex min-w-0 items-center @max-[42rem]/gateway:row-start-2">
          <AppIconStack apps={apps} catalogIcons={catalogIcons} summary={summary} label="Used by" />
        </span>
        <span className="@max-[42rem]/gateway:row-start-3">
          <Badge variant={statusBadgeVariant(status)} size="sm">
            {status.label}
          </Badge>
        </span>
        <ChevronRightIcon
          aria-hidden
          className="size-4 justify-self-end text-muted-foreground @max-[42rem]/gateway:col-start-2 @max-[42rem]/gateway:row-start-1 @max-[42rem]/gateway:row-span-3"
        />
      </button>
    );
  };
  const connectTargets = collectConnectTargets(resources.apps);
  const selectedAccount = accountId ? detailsById.get(accountId)?.account : replacement;
  const linkedTargets = selectedAccount
    ? connectTargets.filter(
        (t) =>
          t.providerId === selectedAccount.provider &&
          resources.apps.some(
            (entry) =>
              entry.app.id === t.appId &&
              (t.scope === "app"
                ? entry.appLinks.some(
                    (link) =>
                      link.account === selectedAccount.id && link.requirement === t.requirement,
                  )
                : entry.linkedAccounts.includes(selectedAccount.id)),
          ),
      )
    : [];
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
                aria-label={query.refreshing ? "Refreshing accounts" : "Refresh accounts"}
                disabled={query.refreshing}
                onClick={reload}
              />
            }
          >
            <RefreshIcon refreshing={query.refreshing} />
          </TooltipTrigger>
          <TooltipPopup side="top">Refresh accounts</TooltipPopup>
        </Tooltip>
        <Button
          size="sm"
          variant="outline"
          disabled={!hasConnectDialogItems}
          onClick={() => setConnectOpen(true)}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          Connect account
        </Button>
      </div>

      {isEmpty ? (
        <SettingsSection title="Accounts">
          <SettingsRow
            title="No accounts connected yet."
            description={
              connectTargets.length > 0
                ? "Choose an installed app requirement to add a personal or shared account."
                : blockedTargets.length > 0
                  ? "Some installed apps need access before you can connect your own personal account."
                  : catalog.length > 0
                    ? `Install an app from the Apps tab (${catalog.length} catalog apps available) to connect an account.`
                    : "Install an app from the Apps tab to connect an account."
            }
            control={
              hasConnectDialogItems ? (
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
            description={`Used only when you or your agents run an app. Sharing an app doesn’t share these.${
              resources.apps.some(({ access }) => access.canManage && !access.canUse)
                ? " An account you shared through an app you manage but can’t use may also appear here."
                : ""
            }`}
          >
            {classified.personal.length === 0 ? (
              <SettingsRow
                title="No personal accounts"
                description="Connect an account to use with your apps."
              />
            ) : (
              <GatewayTable kind="accounts">{classified.personal.map(accountRow)}</GatewayTable>
            )}
          </SettingsSection>
          {classified.appLinked.length > 0 && (
            <SettingsSection
              title="Shared app accounts"
              description="Anyone who can use the app uses these accounts through it. Only the person who connected an account can change it."
            >
              <GatewayTable kind="accounts">{classified.appLinked.map(accountRow)}</GatewayTable>
            </SettingsSection>
          )}
        </>
      )}

      {accountId && (
        <GatewayAccountDialog
          workspace={workspace.publicId}
          accountId={accountId}
          detail={detailsById.get(accountId)}
          reconnect={
            selectedAccount && linkedTargets.length
              ? () => {
                  setAccountId(null);
                  setReplacement(selectedAccount);
                }
              : undefined
          }
          onClose={() => setAccountId(null)}
          onSaved={reload}
        />
      )}
      {replacement && (
        <ConnectAccountDialog
          replace={replacement}
          targets={linkedTargets}
          blockedTargets={[]}
          workspacePublicId={workspace.publicId}
          onConnected={reload}
          onOpenChange={(open) => {
            if (!open) setReplacement(null);
          }}
        />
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
    </div>
  );
}
