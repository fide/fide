import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthMcpClientAccess,
  AuthOrchestrationOperateScope,
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  type EnvironmentId,
  type FideClientA2ASettings,
  type FideEnvironmentApiKey,
  type FideClientProjectEntry,
  type FideClientThreadVisibility,
  type ModelSelection,
  type ProjectId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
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
import { Checkbox } from "~/components/ui/checkbox";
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
import { useProjects } from "~/state/entities";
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
  createEnvironmentApiKeyCommand,
  isUnsupportedClientAccessRpc,
  revokeEnvironmentApiKeyCommand,
} from "./clientCommands";
import { a2aAgentCardUrl, a2aEndpointUrl, clientApiEndpoint } from "./clientEndpoint";
import {
  A2A_DESCRIPTION_MAX_LENGTH,
  A2A_TITLE_MAX_LENGTH,
  isClientConfigDirty,
  isClientConfigReady,
  normalizeAllowedOrigins,
  selectClientProjects,
  type ClientProjectTarget,
} from "./clientSettings.logic";
import { FideEnvironmentApiKeyEditDialog } from "./FideExternalAccessSection";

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
 * advancing to endpoints and Environment API keys.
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
 * Step 3 of the A2A / SDK wizard: copyable endpoint URLs and Environment API key management.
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
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-medium text-foreground">{target.title}</h3>
                  <Badge size="sm" variant="outline">
                    {isActive ? (surface === "a2a" ? "A2A enabled" : "SDK enabled") : "Off"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {surface === "a2a"
                    ? "Connect an A2A v1.0 client using the URLs and an Environment API key below."
                    : "Connect @fide-work/client from your backend using the endpoint and an Environment API key below."}
                </p>
              </div>
              {isActive && entry !== undefined && canWrite ? (
                <DisableSurfaceButton
                  environmentId={environmentId}
                  entry={entry}
                  projectTitle={target.title}
                  surface={surface}
                />
              ) : null}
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

            <SettingsSection title="Environment API keys">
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
                <p className="text-xs text-muted-foreground">
                  External turns use {environment.label}’s provider account. For multi-user or
                  customer-facing apps, use a provider API key or commercial account whose terms
                  allow it.
                </p>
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
  const resolvedProjectDefault = resolveProjectSettings(envSettings, projectId).settings
    .defaultModelSelection;
  const hasProjectDefault = resolvedProjectDefault !== null;
  const projectSettings = {
    ...envSettings,
    defaultModelSelection: resolvedProjectDefault,
  };
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providerEntries = providerInstanceEntriesFor(providers, projectSettings, projectId);
  const defaultModelPresentation = resolveDefaultModelSettingsPresentation(
    {
      entries: providerEntries,
      providers,
      settings: projectSettings,
      projectId,
    },
    messages,
  );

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

  const draft = {
    surface,
    runtimeMode,
    turnLimitSeconds,
    modelSelection,
    allowedOriginsText,
    a2aTitle,
    a2aDescription,
  };
  const dirty = isClientConfigDirty(entry, draft);
  const ready = isClientConfigReady(draft, { hasProjectDefaultModel: hasProjectDefault });
  const disabled = !canWrite || busy;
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
    projectSettings,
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
    } else {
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
        setError("Enter a description of what this agent does.");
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
    }

    setBusy(true);
    setError(null);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId,
        enabled: true,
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

  const requiredMark = (
    <span aria-hidden="true" className="text-destructive">
      *
    </span>
  );

  const runtimeRows = (
    <>
      <SettingsRow
        title={<>Permission mode {requiredMark}</>}
        description={
          runtimeMode === "full-access"
            ? "Runs commands and edits files without approval as this environment's OS user. Use a dedicated sandbox for untrusted callers."
            : "Runs unattended."
        }
        control={
          <Select
            value={runtimeMode}
            onValueChange={(value) => {
              setRuntimeMode(value as RuntimeMode);
              setError(null);
            }}
            disabled={disabled}
          >
            <SelectTrigger size="sm" aria-label="Permission mode" className="min-w-44">
              <SelectValue>
                {runtimeMode === null ? "Choose…" : messages(runtimeModeConfig[runtimeMode].label)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {runtimeModeOptions.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {messages(runtimeModeConfig[mode].label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={hasProjectDefault ? "Model" : <>Model {requiredMark}</>}
        description={
          modelSelection !== undefined
            ? "Custom model for external turns."
            : hasProjectDefault
              ? "Using this project’s default model."
              : "No project default model is set. Choose a model for external turns."
        }
        resetAction={
          hasProjectDefault && modelSelection !== undefined && !disabled ? (
            <SettingResetButton
              ariaLabel="Reset model to project default"
              tooltip="Use project default"
              onClick={() => {
                setModelSelection(undefined);
                setError(null);
              }}
            />
          ) : null
        }
        control={
          pickerSelection ? (
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
              {hasProjectDefault && modelSelection === undefined ? (
                <Badge size="sm" variant="outline">
                  Project default
                </Badge>
              ) : null}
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
                {...(!hasProjectDefault && modelSelection === undefined
                  ? { triggerLabel: "Choose…" }
                  : {})}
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
                      createModelSelection(
                        modelSelection.instanceId,
                        modelSelection.model,
                        options,
                      ),
                    );
                    setError(null);
                  }}
                />
              ) : null}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">No providers available</span>
          )
        }
      />
      <SettingsRow
        title={<>Turn limit {requiredMark}</>}
        description="Seconds before an unattended turn is interrupted."
        control={
          <div className="flex items-center gap-1.5">
            <Input
              name="turnLimitSeconds"
              aria-label="Turn limit in seconds"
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
              className="w-24 text-right"
            />
            <span className="text-xs text-muted-foreground">s</span>
          </div>
        }
      />
    </>
  );

  const primaryLabel = busy ? "Saving…" : !canWrite || !dirty ? "Next" : "Save & continue";

  return (
    <>
      <FixedStepPanel>
        <div className="space-y-4">
          <h3 className="text-sm font-medium text-foreground">
            {a2aOnly
              ? `Configure A2A v1.0 for ${projectTitle}`
              : `Configure Client SDK for ${projectTitle}`}
          </h3>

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
                {runtimeRows}
                <SettingsRow
                  title={<>Agent name {requiredMark}</>}
                  description="Published in the Agent Card."
                  control={
                    <Input
                      name="a2aTitle"
                      aria-label="Agent name"
                      value={a2aTitle}
                      onChange={(event) => {
                        setA2aTitle(event.target.value);
                        setError(null);
                      }}
                      placeholder={projectTitle}
                      maxLength={A2A_TITLE_MAX_LENGTH}
                      required
                      disabled={disabled}
                      className="w-56 sm:w-64"
                    />
                  }
                />
                <div className="flex flex-col gap-2 px-3 py-3.5 sm:px-4">
                  <label htmlFor="a2a-description" className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">
                      Description {requiredMark}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      What this agent does, published in the Agent Card.
                    </span>
                  </label>
                  <Textarea
                    id="a2a-description"
                    name="a2aDescription"
                    rows={2}
                    value={a2aDescription}
                    onChange={(event) => {
                      setA2aDescription(event.target.value);
                      setError(null);
                    }}
                    placeholder="What this agent does"
                    maxLength={A2A_DESCRIPTION_MAX_LENGTH}
                    disabled={disabled}
                  />
                </div>
              </SettingsSection>
            ) : (
              <SettingsSection title="Client API settings">
                {runtimeRows}
                <div className="flex flex-col gap-2 px-3 py-3.5 sm:px-4">
                  <label htmlFor="sdk-allowed-origins" className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">
                      Allowed browser origins (CORS)
                    </span>
                    <span className="text-xs text-muted-foreground">
                      One origin per line for browser SSE.
                    </span>
                  </label>
                  <Textarea
                    id="sdk-allowed-origins"
                    name="allowedOrigins"
                    rows={2}
                    value={allowedOriginsText}
                    onChange={(event) => setAllowedOriginsText(event.target.value)}
                    placeholder={"https://app.example.com\nhttp://localhost:5173"}
                    disabled={disabled}
                  />
                </div>
              </SettingsSection>
            )}
          </form>
        </div>
      </FixedStepPanel>

      {error !== null ? (
        <div
          role="alert"
          className="border-t border-destructive/30 bg-destructive/5 px-6 py-2.5 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      <WizardFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onBack}>
          Back
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={busy || (canWrite && dirty && !ready)}
          onClick={() => void saveAndContinue()}
        >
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

function DisableSurfaceButton({
  environmentId,
  entry,
  projectTitle,
  surface,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FideClientProjectEntry;
  readonly projectTitle: string;
  readonly surface: ClientPanelSurface;
}) {
  const runConfigure = useAtomCommand(configureClientAccessCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function turnOff() {
    const label = surface === "a2a" ? "A2A v1.0" : "the Client API";
    const confirmed = await requestConfirmDialog(
      `Turn off ${label} for "${projectTitle}"? New requests will be rejected and active streams will close immediately.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setError(null);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId: entry.projectId,
        enabled: surface === "a2a" ? entry.enabled : false,
        runtimeMode: entry.runtimeMode,
        turnLimitSeconds: entry.turnLimitSeconds,
        allowedOrigins: entry.allowedOrigins,
        ...(entry.modelSelection === undefined ? {} : { modelSelection: entry.modelSelection }),
        ...(surface === "a2a" || entry.a2a === undefined ? {} : { a2a: entry.a2a }),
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
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => void turnOff()}
      >
        {busy ? "Turning off…" : surface === "a2a" ? "Turn off A2A" : "Turn off Client API"}
      </Button>
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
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

const KEY_ACCESS_LABELS: Record<AuthMcpClientAccess, string> = {
  "read-only": "Read only",
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

const KEY_VISIBILITY_LABELS: Record<FideClientThreadVisibility, string> = {
  "own-threads": "Own threads",
  "all-threads": "All threads",
};

function describeKeyScopeForProject(
  key: FideEnvironmentApiKey,
  projectTitles: ReadonlyMap<ProjectId, string>,
): string {
  if (key.scope.kind === "environment") return "All projects";
  if (key.scope.projectIds.length === 0) return "No projects";
  if (key.scope.projectIds.length === 1) {
    const id = key.scope.projectIds[0]!;
    return projectTitles.get(id) ?? id;
  }
  const names = key.scope.projectIds.map((id) => projectTitles.get(id) ?? id);
  return names.length <= 2 ? names.join(", ") : `${names.length} projects`;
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
  const runCreate = useAtomCommand(createEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const allProjects = useProjects();
  const envProjects = selectClientProjects(allProjects, environmentId);
  const projectTitles = new Map<ProjectId, string>(
    envProjects.map((project) => [project.projectId, project.title]),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scopeMode, setScopeMode] = useState<"projects" | "environment">("projects");
  const [selectedProjectIds, setSelectedProjectIds] = useState<ReadonlyArray<ProjectId>>([
    entry.projectId,
  ]);
  const [accessLevel, setAccessLevel] = useState<AuthMcpClientAccess>(entry.runtimeMode);
  const [threadVisibility, setThreadVisibility] =
    useState<FideClientThreadVisibility>("own-threads");
  const [revealed, setRevealed] = useState<{
    readonly name: string;
    readonly secret: string;
  } | null>(null);
  const [editingKey, setEditingKey] = useState<FideEnvironmentApiKey | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  function toggleProject(projectId: ProjectId, checked: boolean) {
    setSelectedProjectIds((current) =>
      checked
        ? current.includes(projectId)
          ? current
          : [...current, projectId]
        : current.filter((id) => id !== projectId),
    );
    setError(null);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (name === "") return;
    if (scopeMode === "projects" && selectedProjectIds.length === 0) {
      setError("Select at least one project, or switch scope to All projects.");
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await runCreate({
      environmentId,
      input: {
        name,
        scope:
          scopeMode === "environment"
            ? { kind: "environment" }
            : { kind: "projects", projectIds: [...selectedProjectIds] },
        threadVisibility,
        accessLevel,
      },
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
      input: { keyId },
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
            <li key={key.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{key.name}</span>
              <Badge variant="outline" size="sm">
                {describeKeyScopeForProject(key, projectTitles)}
              </Badge>
              <Badge variant="outline" size="sm">
                {KEY_ACCESS_LABELS[key.accessLevel]}
              </Badge>
              <Badge variant="outline" size="sm">
                {KEY_VISIBILITY_LABELS[key.threadVisibility]}
              </Badge>
              <code className="hidden text-xs text-muted-foreground sm:inline">{key.prefix}…</code>
              {canWrite ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setEditingKey(key)}
                >
                  Edit
                </Button>
              ) : null}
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

      <form className="flex flex-col gap-3" onSubmit={(event) => void create(event)}>
        <div className="flex items-center gap-2">
          <Input
            name="name"
            aria-label="Key name"
            placeholder="Key name (e.g. Production backend)"
            maxLength={100}
            required
            disabled={!canWrite || busy}
            className="min-w-0 flex-1"
          />
          <Button type="submit" variant="outline" className="shrink-0" disabled={!canWrite || busy}>
            Create key
          </Button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Projects</span>
            <Select
              value={scopeMode}
              onValueChange={(value) => {
                setScopeMode(value as "projects" | "environment");
                setError(null);
              }}
              disabled={!canWrite || busy}
            >
              <SelectTrigger size="sm" aria-label="Projects">
                <SelectValue>
                  {scopeMode === "environment"
                    ? "All projects"
                    : envProjects.length > 1
                      ? "Selected projects"
                      : "This project"}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                <SelectItem value="projects">
                  {envProjects.length > 1 ? "Selected projects" : "This project"}
                </SelectItem>
                <SelectItem value="environment">All projects</SelectItem>
              </SelectPopup>
            </Select>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Permissions</span>
            <Select
              value={accessLevel}
              onValueChange={(value) => setAccessLevel(value as AuthMcpClientAccess)}
              disabled={!canWrite || busy}
            >
              <SelectTrigger size="sm" aria-label="Permissions">
                <SelectValue>{KEY_ACCESS_LABELS[accessLevel]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {AuthMcpClientAccess.literals.map((level) => (
                  <SelectItem key={level} value={level}>
                    {KEY_ACCESS_LABELS[level]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Threads</span>
            <Select
              value={threadVisibility}
              onValueChange={(value) => setThreadVisibility(value as FideClientThreadVisibility)}
              disabled={!canWrite || busy}
            >
              <SelectTrigger size="sm" aria-label="Threads">
                <SelectValue>{KEY_VISIBILITY_LABELS[threadVisibility]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                <SelectItem value="own-threads">Own threads</SelectItem>
                <SelectItem value="all-threads">All threads</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        </div>

        {scopeMode === "projects" && envProjects.length > 1 ? (
          <div className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-background/50 px-3 py-2">
            <span className="text-xs text-muted-foreground">Allowed projects</span>
            <div className="flex flex-wrap gap-3">
              {envProjects.map((project) => (
                <label
                  key={project.projectId}
                  className="flex items-center gap-1.5 text-xs text-foreground"
                >
                  <Checkbox
                    checked={selectedProjectIds.includes(project.projectId)}
                    onCheckedChange={(checked) =>
                      toggleProject(project.projectId, checked === true)
                    }
                    disabled={!canWrite || busy}
                  />
                  <span>{project.title}</span>
                </label>
              ))}
            </div>
          </div>
        ) : null}
      </form>

      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <FideEnvironmentApiKeyEditDialog
        environmentId={environmentId}
        apiKey={editingKey}
        onClose={() => setEditingKey(null)}
        onSaved={reload}
      />
    </div>
  );
}
