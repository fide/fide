import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  type EnvironmentId,
  type FideClientA2ASettings,
  type FideClientProjectEntry,
  type ModelSelection,
  type ProjectId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import type * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { useMessages } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useContext, useState, type FormEvent, type ReactNode } from "react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
import { TraitsPicker } from "~/components/chat/TraitsPicker";
import { resolveDefaultModelSettingsPresentation } from "~/components/settings/ProjectDefaultsSettings.logic";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { WizardFooter } from "~/components/ui/wizard";
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import type { EnvironmentPresentation } from "~/state/environments";
import { formatEnvironmentQueryError } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { describeFailure } from "../plugins/pluginScope";
import {
  clientAccessCommandOptions,
  clientAccessList,
  configureClientAccessCommand,
  createClientKeyCommand,
  isUnsupportedClientAccessRpc,
  revokeClientKeyCommand,
} from "./clientCommands";
import { a2aAgentCardUrl, a2aEndpointUrl, clientApiEndpoint } from "./clientEndpoint";
import {
  isClientConfigDirty,
  normalizeAllowedOrigins,
  type ClientProjectTarget,
} from "./clientSettings.logic";

const A2A_TITLE_MAX_LENGTH = 200;
const A2A_DESCRIPTION_MAX_LENGTH = 2000;

export type ClientPanelSurface = "sdk" | "a2a";

const useReloadList = (environmentId: EnvironmentId) => {
  const registry = useContext(RegistryContext);
  return () => registry.refresh(clientAccessList({ environmentId, input: {} }));
};

const failureText = (outcome: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => describeFailure(squashAtomCommandFailure(outcome));

export function useClientAccessText(environment: EnvironmentPresentation) {
  const messages = useMessages();
  return (cause: Cause.Cause<unknown>) => {
    if (!isUnsupportedClientAccessRpc(cause)) return formatEnvironmentQueryError(cause, messages);
    return environment.serverConfig?.environment.capabilities.fideServer === true
      ? `Update Fide on ${environment.label} to set up the Client API.`
      : `${environment.label} runs T3 Code. The Client API requires a Fide server.`;
  };
}

function FixedStepPanel({ children }: { readonly children: ReactNode }) {
  return (
    <div
      data-slot="dialog-panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background/80 ring-1 ring-black/5 dark:bg-white/2 dark:ring-white/5"
    >
      <ScrollArea>
        <div className="px-6 py-5">{children}</div>
      </ScrollArea>
    </div>
  );
}

/**
 * Step 2 of the A2A / SDK wizard: configure one project's external access settings and save before
 * advancing to endpoints and Server API keys.
 */
export function FideClientConfigureStep({
  environment,
  environmentLabel,
  target,
  surface,
  onBack,
  onCancel,
  onContinue,
}: {
  readonly environment: EnvironmentPresentation;
  readonly environmentLabel: string;
  readonly target: ClientProjectTarget;
  readonly surface: ClientPanelSurface;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onContinue: () => void;
}) {
  const environmentId = environment.environmentId;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const result = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const accessText = useClientAccessText(environment);

  if (AsyncResult.isFailure(result)) {
    return (
      <>
        <FixedStepPanel>
          <SettingsGroup>
            <SettingsRow title="Client API unavailable" description={accessText(result.cause)} />
          </SettingsGroup>
        </FixedStepPanel>
        <WizardFooter>
          <Button type="button" variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" disabled>
            Next
          </Button>
        </WizardFooter>
      </>
    );
  }

  if (!AsyncResult.isSuccess(result)) {
    return (
      <>
        <FixedStepPanel>
          <ConfigureStepSkeleton surface={surface} />
        </FixedStepPanel>
        <WizardFooter>
          <Button type="button" variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" disabled>
            Next
          </Button>
        </WizardFooter>
      </>
    );
  }

  const entry = result.value.projects.find((candidate) => candidate.projectId === target.projectId);
  return (
    <ConfigureStepForm
      key={`${surface}:${target.projectId}:${entry?.enabled ?? "new"}:${entry?.a2a ? "a2a" : "noa2a"}`}
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      projectId={target.projectId}
      projectTitle={target.title}
      entry={entry}
      canWrite={canWriteAccess && canOperate}
      surface={surface}
      onBack={onBack}
      onCancel={onCancel}
      onContinue={onContinue}
    />
  );
}

/**
 * Step 3 of the A2A / SDK wizard: copyable endpoint URLs and Server API key management.
 */
export function FideClientConnectStep({
  environment,
  target,
  surface,
  onBack,
  onDone,
}: {
  readonly environment: EnvironmentPresentation;
  readonly target: ClientProjectTarget;
  readonly surface: ClientPanelSurface;
  readonly onBack: () => void;
  readonly onDone: () => void;
}) {
  const environmentId = environment.environmentId;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const result = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const accessText = useClientAccessText(environment);
  const canWrite = canWriteAccess && canOperate;
  const entry = AsyncResult.isSuccess(result)
    ? result.value.projects.find((candidate) => candidate.projectId === target.projectId)
    : undefined;
  const isActive =
    surface === "a2a"
      ? entry?.enabled === true && entry.a2a !== undefined
      : entry?.enabled === true;

  return (
    <>
      <FixedStepPanel>
        {AsyncResult.isFailure(result) ? (
          <SettingsGroup>
            <SettingsRow title="Client API unavailable" description={accessText(result.cause)} />
          </SettingsGroup>
        ) : !AsyncResult.isSuccess(result) ? (
          <ConnectStepSkeleton />
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-medium text-foreground">{target.title}</h3>
                  <Badge size="sm" variant="outline">
                    {isActive ? (surface === "a2a" ? "A2A enabled" : "SDK enabled") : "Off"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {surface === "a2a"
                    ? "Connect an A2A v1.0 client using the URLs and a project Server API key below."
                    : "Connect @fide-work/client from your backend using the endpoint and a Server API key below."}
                </p>
              </div>
            </div>

            <SettingsSection title={surface === "a2a" ? "Endpoints" : "Endpoint"}>
              <div className="flex flex-col gap-3 px-3 py-4 sm:px-4">
                {!isActive ? (
                  <p className="text-xs text-muted-foreground">
                    {surface === "a2a" ? "A2A v1.0" : "Client API"} is currently turned off for{" "}
                    {target.title}. Go back to Configure to turn it on.
                  </p>
                ) : surface === "a2a" ? (
                  <A2AEndpointRows environmentId={environmentId} projectId={target.projectId} />
                ) : (
                  <EndpointRow environmentId={environmentId} projectId={target.projectId} />
                )}
              </div>
            </SettingsSection>

            <SettingsSection title="Server API keys">
              <div className="flex flex-col gap-3 px-3 py-4 sm:px-4">
                {surface === "a2a" && isActive && entry?.a2a !== undefined ? (
                  <AgentCardAuthToggle
                    environmentId={environmentId}
                    entry={entry}
                    canWrite={canWrite}
                  />
                ) : null}
                {entry !== undefined ? (
                  <KeysList environmentId={environmentId} entry={entry} canWrite={canWrite} />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Go back to Configure and save settings before creating keys.
                  </p>
                )}
              </div>
            </SettingsSection>
          </div>
        )}
      </FixedStepPanel>
      <WizardFooter>
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </WizardFooter>
    </>
  );
}

function ConfigureStepSkeleton({ surface }: { readonly surface: ClientPanelSurface }) {
  return (
    <div role="status" aria-busy="true" className="space-y-4">
      <span className="sr-only">Loading project settings…</span>
      <Skeleton className="h-4 w-56" />
      <div className="space-y-4 rounded-xl border border-border/60 bg-card/50 p-4">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-4 w-32" />
          <Skeleton shape="pill" className="h-5 w-9" />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton shape="card" className="h-9 w-full" />
            </div>
          ))}
        </div>
        {surface === "a2a" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton shape="card" className="h-9 w-full" />
            </div>
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton shape="card" className="h-14 w-full" />
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <Skeleton className="h-3.5 w-44" />
            <Skeleton shape="card" className="h-14 w-full" />
          </div>
        )}
      </div>
    </div>
  );
}

function ConnectStepSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-5">
      <span className="sr-only">Loading endpoints and keys…</span>
      <div className="space-y-3 rounded-xl border border-border/60 bg-card/50 p-4">
        <Skeleton className="h-4 w-28" />
        <Skeleton shape="card" className="h-9 w-full" />
      </div>
      <div className="space-y-3 rounded-xl border border-border/60 bg-card/50 p-4">
        <Skeleton className="h-4 w-28" />
        <div className="flex items-center gap-2">
          <Skeleton shape="card" className="h-9 w-64" />
          <Skeleton shape="card" className="h-9 w-24" />
        </div>
      </div>
    </div>
  );
}

function ConfigureStepForm({
  environmentId,
  environmentLabel,
  projectId,
  projectTitle,
  entry,
  canWrite,
  surface,
  onBack,
  onCancel,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly entry: FideClientProjectEntry | undefined;
  readonly canWrite: boolean;
  readonly surface: ClientPanelSurface;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onContinue: () => void;
}) {
  const a2aOnly = surface === "a2a";
  const showSdk = !a2aOnly;
  const messages = useMessages();
  const runConfigure = useAtomCommand(configureClientAccessCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const envSettings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providerEntries = providerInstanceEntriesFor(providers, envSettings, projectId);
  const defaultModelPresentation = resolveDefaultModelSettingsPresentation(
    {
      entries: providerEntries,
      providers,
      settings: envSettings,
      projectId,
    },
    messages,
  );

  // Start toggled on for first-time setup so required settings are immediately visible; nothing
  // persists until the user advances with Save & continue.
  const [enabled, setEnabled] = useState(entry === undefined ? true : entry.enabled);
  const [a2aEnabled, setA2aEnabled] = useState(entry?.a2a !== undefined ? entry.enabled : true);
  // No default: an operator picks the mode, so no endpoint silently gets Full access.
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode | null>(entry?.runtimeMode ?? null);
  const [turnLimitSeconds, setTurnLimitSeconds] = useState(
    String(entry?.turnLimitSeconds ?? FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS),
  );
  const [modelSelection, setModelSelection] = useState<ModelSelection | undefined>(
    entry?.modelSelection,
  );
  const [allowedOriginsText, setAllowedOriginsText] = useState(
    entry?.allowedOrigins.join("\n") ?? "",
  );
  const [a2aTitle, setA2aTitle] = useState(entry?.a2a?.title ?? projectTitle);
  const [a2aDescription, setA2aDescription] = useState(entry?.a2a?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = isClientConfigDirty(entry, {
    surface,
    enabled,
    a2aEnabled,
    runtimeMode,
    turnLimitSeconds,
    modelSelection,
    allowedOriginsText,
    a2aTitle,
    a2aDescription,
  });
  const effectiveEnabled = a2aOnly ? (a2aEnabled ? true : (entry?.enabled ?? false)) : enabled;
  const turningOff = a2aOnly ? !a2aEnabled : !enabled;
  const disabled = !canWrite || busy;
  const rowClassName = "flex flex-col gap-4 px-3 py-4 sm:px-4";
  const pickerSelection =
    modelSelection ??
    defaultModelPresentation.selection ??
    (providerEntries[0]
      ? {
          instanceId: providerEntries[0].instanceId,
          model: providerEntries[0].models[0]?.slug ?? "",
        }
      : null);
  const activeProviderEntry = pickerSelection
    ? providerEntries.find((candidate) => candidate.instanceId === pickerSelection.instanceId)
    : undefined;
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    envSettings,
    providers,
    pickerSelection?.instanceId,
    pickerSelection?.model,
  );

  async function saveAndContinue() {
    if (!canWrite || !dirty) {
      onContinue();
      return;
    }
    if (runtimeMode === null) {
      setError("Choose a permission mode.");
      return;
    }
    const turnLimitRaw = Number(turnLimitSeconds);
    if (
      !Number.isInteger(turnLimitRaw) ||
      turnLimitRaw < FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS ||
      turnLimitRaw > FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS
    ) {
      setError(
        `Turn limit must be ${FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}–${FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS} seconds.`,
      );
      return;
    }
    const allowedOrigins = showSdk
      ? normalizeAllowedOrigins(allowedOriginsText)
      : (entry?.allowedOrigins ?? []);

    let a2a: FideClientA2ASettings | undefined;
    if (!a2aOnly) {
      a2a = entry?.a2a;
    } else if (effectiveEnabled && a2aEnabled) {
      const title = a2aTitle.trim();
      const description = a2aDescription.trim();
      if (title === "") {
        setError("Enter an agent name.");
        return;
      }
      if (title.length > A2A_TITLE_MAX_LENGTH) {
        setError(`Agent name must be at most ${A2A_TITLE_MAX_LENGTH} characters.`);
        return;
      }
      if (description === "") {
        setError("Enter an agent description.");
        return;
      }
      if (description.length > A2A_DESCRIPTION_MAX_LENGTH) {
        setError(`Agent description must be at most ${A2A_DESCRIPTION_MAX_LENGTH} characters.`);
        return;
      }
      a2a = {
        title,
        description,
        requireAuthForCard: entry?.a2a?.requireAuthForCard ?? false,
      };
    } else if (!effectiveEnabled && a2aEnabled) {
      a2a = entry?.a2a;
    }

    setBusy(true);
    setError(null);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId,
        enabled: effectiveEnabled,
        runtimeMode,
        turnLimitSeconds: turnLimitRaw,
        allowedOrigins,
        ...(modelSelection === undefined ? {} : { modelSelection }),
        ...(a2a === undefined ? {} : { a2a }),
      },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
    onContinue();
  }

  const runtimeFields = (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Permission mode</span>
          <Select
            value={runtimeMode}
            onValueChange={(value) => {
              setRuntimeMode(value as RuntimeMode);
              setError(null);
            }}
            disabled={disabled}
          >
            <SelectTrigger aria-label="Permission mode" className="w-full">
              <SelectValue>
                {runtimeMode === null ? "Choose…" : messages(runtimeModeConfig[runtimeMode].label)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {runtimeModeOptions.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {messages(runtimeModeConfig[mode].label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {runtimeMode === "full-access" ? (
            <span className="text-xs text-muted-foreground">
              Runs commands and edits files without approval.
            </span>
          ) : runtimeMode === null ? (
            <span className="text-xs text-muted-foreground">Required. Runs unattended.</span>
          ) : null}
        </div>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
          Turn limit (s)
          <Input
            name="turnLimitSeconds"
            type="number"
            min={FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}
            max={FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS}
            value={turnLimitSeconds}
            onChange={(event) => {
              setTurnLimitSeconds(event.target.value);
              setError(null);
            }}
            required
            disabled={disabled}
          />
        </label>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Model</span>
        {pickerSelection ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <ProviderModelPicker
              environmentId={environmentId}
              disabled={disabled}
              activeInstanceId={pickerSelection.instanceId}
              model={pickerSelection.model}
              lockedProvider={null}
              instanceEntries={providerEntries}
              modelOptionsByInstance={modelOptionsByInstance}
              isComposerOwned={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel="Model"
              {...(modelSelection === undefined ? { triggerLabel: "Project default" } : {})}
              onInstanceModelChange={(instanceId, model) => {
                setModelSelection(pickModelSelection(modelSelection ?? null, instanceId, model));
                setError(null);
              }}
            />
            {modelSelection !== undefined && activeProviderEntry ? (
              <TraitsPicker
                provider={activeProviderEntry.driverKind}
                models={activeProviderEntry.models}
                model={modelSelection.model}
                modelOptions={modelSelection.options ?? []}
                allowPromptInjectedEffort={false}
                disabled={disabled}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) => {
                  setModelSelection(
                    createModelSelection(modelSelection.instanceId, modelSelection.model, options),
                  );
                  setError(null);
                }}
              />
            ) : null}
            {modelSelection !== undefined && !disabled ? (
              <SettingResetButton
                ariaLabel="Reset model to project default"
                tooltip="Use project default"
                onClick={() => {
                  setModelSelection(undefined);
                  setError(null);
                }}
              />
            ) : null}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">No providers available</span>
        )}
      </div>
    </div>
  );

  const primaryLabel = busy
    ? "Saving…"
    : !canWrite || !dirty
      ? "Next"
      : turningOff
        ? "Save & disable"
        : "Save & continue";

  return (
    <>
      <FixedStepPanel>
        <div className="space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-medium text-foreground">
              {a2aOnly
                ? `Configure A2A v1.0 for ${projectTitle}`
                : `Configure Client SDK for ${projectTitle}`}
            </h3>
            <p className="text-xs text-muted-foreground">
              External turns use {environmentLabel}’s signed-in provider account. For multi-user or
              customer-facing apps, use a provider API key or commercial account whose terms allow
              it.
            </p>
          </div>

          {!canWrite ? (
            <p className="text-xs text-muted-foreground">
              Requires Manage access and Operate permissions on {environmentLabel}. You can continue
              to view existing endpoints and keys.
            </p>
          ) : null}

          <form
            aria-busy={busy}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void saveAndContinue();
            }}
          >
            {a2aOnly ? (
              <SettingsSection title="A2A settings">
                <div className={rowClassName}>
                  <label className="flex items-center justify-between gap-3 text-sm font-medium">
                    <span>Enable A2A v1.0</span>
                    <Switch
                      checked={a2aEnabled}
                      onCheckedChange={(checked) => {
                        setA2aEnabled(checked);
                        if (checked) setEnabled(true);
                        setError(null);
                      }}
                      disabled={disabled}
                    />
                  </label>
                  {a2aEnabled ? (
                    <>
                      {runtimeFields}
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                          Agent name
                          <Input
                            name="a2aTitle"
                            value={a2aTitle}
                            onChange={(event) => {
                              setA2aTitle(event.target.value);
                              setError(null);
                            }}
                            placeholder={projectTitle}
                            maxLength={A2A_TITLE_MAX_LENGTH}
                            required
                            disabled={disabled}
                          />
                        </label>
                        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                          Description
                          <Textarea
                            name="a2aDescription"
                            rows={2}
                            value={a2aDescription}
                            onChange={(event) => {
                              setA2aDescription(event.target.value);
                              setError(null);
                            }}
                            placeholder="What this agent does"
                            maxLength={A2A_DESCRIPTION_MAX_LENGTH}
                            required
                            disabled={disabled}
                          />
                        </label>
                      </div>
                    </>
                  ) : null}
                </div>
              </SettingsSection>
            ) : (
              <SettingsSection title="Client API settings">
                <div className={rowClassName}>
                  <label className="flex items-center justify-between gap-3 text-sm font-medium">
                    <span>Enable Client API</span>
                    <Switch
                      checked={enabled}
                      onCheckedChange={(checked) => {
                        setEnabled(checked);
                        setError(null);
                      }}
                      disabled={disabled}
                    />
                  </label>
                  {enabled ? (
                    <>
                      {runtimeFields}
                      <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                        Allowed browser origins (CORS)
                        <Textarea
                          name="allowedOrigins"
                          rows={2}
                          value={allowedOriginsText}
                          onChange={(event) => setAllowedOriginsText(event.target.value)}
                          placeholder={"https://app.example.com\nhttp://localhost:5173"}
                          disabled={disabled}
                        />
                        <span className="font-normal text-muted-foreground">
                          One origin per line for browser SSE.
                        </span>
                      </label>
                    </>
                  ) : null}
                </div>
              </SettingsSection>
            )}
          </form>

          {error !== null ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
            >
              {error}
            </div>
          ) : null}
        </div>
      </FixedStepPanel>

      <WizardFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onBack}>
          Back
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" disabled={busy} onClick={() => void saveAndContinue()}>
          {primaryLabel}
        </Button>
      </WizardFooter>
    </>
  );
}

function EndpointRow({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  if (prepared === null) return null;
  const endpoint = clientApiEndpoint(
    { targetTag: prepared.target._tag, httpBaseUrl: prepared.httpBaseUrl },
    projectId,
  );
  if (endpoint.kind === "indirect") {
    return (
      <p className="text-xs text-muted-foreground">
        Direct HTTPS origin required (relay does not proxy Client API):{" "}
        <code className="font-mono text-foreground">{endpoint.path}</code>
      </p>
    );
  }
  return (
    <div className="space-y-1.5">
      <CopyableUrlRow label="Endpoint" url={endpoint.url} copyLabel="Copy endpoint URL" />
      {endpoint.reach !== "public" ? (
        <p className="text-xs text-muted-foreground">
          {endpoint.reach === "loopback" ? "Loopback only." : "Local network only."} Use this
          environment&apos;s public HTTPS origin for remote apps.
        </p>
      ) : null}
    </div>
  );
}

function CopyableUrlRow({
  label,
  url,
  copyLabel,
}: {
  readonly label: string;
  readonly url: string;
  readonly copyLabel: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{url}</span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={copyLabel}
        onClick={() => copyToClipboard(url)}
      >
        {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </div>
  );
}

function A2AEndpointRows({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  if (prepared === null) return null;
  const connection = { targetTag: prepared.target._tag, httpBaseUrl: prepared.httpBaseUrl };
  const endpointUrl = a2aEndpointUrl(connection, projectId);
  const agentCardUrl = a2aAgentCardUrl(connection, projectId);
  if (endpointUrl === null || agentCardUrl === null) {
    const encoded = encodeURIComponent(projectId);
    return (
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>Direct HTTPS origin required (relay does not proxy A2A):</p>
        <p className="font-mono text-foreground">/api/a2a/{encoded}</p>
        <p className="font-mono text-foreground">/api/a2a/{encoded}/.well-known/agent-card.json</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <CopyableUrlRow label="A2A endpoint" url={endpointUrl} copyLabel="Copy A2A endpoint URL" />
      <CopyableUrlRow label="Agent Card" url={agentCardUrl} copyLabel="Copy Agent Card URL" />
    </div>
  );
}

function AgentCardAuthToggle({
  environmentId,
  entry,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FideClientProjectEntry;
  readonly canWrite: boolean;
}) {
  const runConfigure = useAtomCommand(configureClientAccessCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a2a = entry.a2a;
  if (a2a === undefined) return null;

  async function toggle(checked: boolean) {
    if (a2a === undefined) return;
    setBusy(true);
    setError(null);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId: entry.projectId,
        enabled: entry.enabled,
        runtimeMode: entry.runtimeMode,
        turnLimitSeconds: entry.turnLimitSeconds,
        allowedOrigins: entry.allowedOrigins,
        ...(entry.modelSelection === undefined ? {} : { modelSelection: entry.modelSelection }),
        a2a: {
          title: a2a.title,
          description: a2a.description,
          requireAuthForCard: checked,
        },
      },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
  }

  return (
    <div className="space-y-2 border-b border-border/60 pb-3">
      <label className="flex items-center justify-between gap-3 text-sm">
        <span className="flex flex-col gap-0.5">
          <span>Require API key for Agent Card</span>
          <span className="text-xs text-muted-foreground">
            A2A calls always require an API key. Turn this on to require one for the Agent Card URL
            too.
          </span>
        </span>
        <Switch
          checked={a2a.requireAuthForCard}
          onCheckedChange={(checked) => void toggle(checked)}
          disabled={!canWrite || busy}
        />
      </label>
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function KeysList({
  environmentId,
  entry,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FideClientProjectEntry;
  readonly canWrite: boolean;
}) {
  const runCreate = useAtomCommand(createClientKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeClientKeyCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{
    readonly name: string;
    readonly secret: string;
  } | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (name === "") return;
    setBusy(true);
    setError(null);
    const outcome = await runCreate({
      environmentId,
      input: { projectId: entry.projectId, name },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    form.reset();
    setRevealed({ name: outcome.value.key.name, secret: outcome.value.secret });
    reload();
  }

  async function revoke(keyId: string, name: string) {
    const confirmed = await requestConfirmDialog(
      `Revoke "${name}"? Apps using this key and any active streams minted by it stop working right away.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setError(null);
    const outcome = await runRevoke({
      environmentId,
      input: { projectId: entry.projectId, keyId },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
  }

  return (
    <div className="flex flex-col gap-3">
      {revealed !== null ? (
        <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                Copy your new key “{revealed.name}”
              </p>
              <p className="text-xs text-muted-foreground">
                Shown once. Store it on your app&apos;s server (never in browser code).
              </p>
            </div>
            <Button type="button" size="xs" variant="ghost" onClick={() => setRevealed(null)}>
              Dismiss
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-background/80 px-2.5 py-1.5 font-mono text-xs text-foreground">
              {revealed.secret}
            </code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => copyToClipboard(revealed.secret)}
            >
              {isCopied ? "Copied" : "Copy key"}
            </Button>
          </div>
        </div>
      ) : null}

      {entry.keys.length === 0 ? (
        <span className="text-xs text-muted-foreground">No keys yet.</span>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
          {entry.keys.map((key) => (
            <li key={key.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{key.name}</span>
              <code className="hidden text-xs text-muted-foreground sm:inline">{key.prefix}…</code>
              <span className="text-xs text-muted-foreground">
                {new Date(key.createdAt).toLocaleDateString()}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!canWrite || busy}
                onClick={() => void revoke(key.id, key.name)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}

      <form className="flex items-center gap-2" onSubmit={(event) => void create(event)}>
        <Input
          name="name"
          aria-label="Key name"
          placeholder="Key name (e.g. Production backend)"
          maxLength={100}
          required
          disabled={!canWrite || busy}
          className="min-w-0 flex-1 sm:max-w-72"
        />
        <Button type="submit" variant="outline" disabled={!canWrite || busy}>
          Create key
        </Button>
      </form>

      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
