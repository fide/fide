import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { TraitsPicker } from "~/components/chat/TraitsPicker";
import { resolveDefaultModelSettingsPresentation } from "~/components/settings/ProjectDefaultsSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useFideProviderEligibility } from "../useFideProviderEligibility";
import {
  blockedProjectDefaultsWarning,
  hasNoKeyEligibleProviders,
  keyModelOverrideWarning,
  keyProviderBlockMessage,
  type ClientProjectTarget,
} from "./clientSettings.logic";

const WARNING_CLASSNAME =
  "rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground";

/**
 * The model override of an Environment API key. Without one, turns use each project's default
 * model; the picker offers the models of the first project in scope. Keys run turns only on
 * usage-billed providers, so other providers are disabled and saved choices on them are flagged.
 */
export function KeyModelPicker({
  environmentId,
  projects,
  value,
  onChange,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  /** The projects this key can reach. */
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly value: ModelSelection | undefined;
  readonly onChange: (value: ModelSelection | undefined) => void;
  readonly disabled: boolean;
}) {
  const messages = useMessages();
  const envSettings = useEnvironmentSettings(environmentId);
  const eligibility = useFideProviderEligibility(environmentId, { commercialOnly: true });
  const projectDefaults = projects.map((project) => ({
    title: project.title,
    selection: resolveProjectSettings(envSettings, project.projectId).settings
      .defaultModelSelection,
  }));
  const hasProjectDefault = projectDefaults.every((project) => project.selection !== null);
  const projectId = projects[0]?.projectId ?? null;
  const projectSettings = {
    ...envSettings,
    defaultModelSelection: resolveProjectSettings(envSettings, projectId).settings
      .defaultModelSelection,
  };
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providerEntries = providerInstanceEntriesFor(providers, projectSettings, projectId);
  const defaultModelPresentation = resolveDefaultModelSettingsPresentation(
    { entries: providerEntries, providers, settings: projectSettings, projectId },
    messages,
  );
  const pickerSelection =
    value ??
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
  const overrideWarning = keyModelOverrideWarning(eligibility, value);
  const noEligibleProviders = hasNoKeyEligibleProviders(eligibility);
  // With no usage-billed provider at all, the setup notice already covers every project default.
  const projectDefaultsWarning = noEligibleProviders
    ? null
    : blockedProjectDefaultsWarning(eligibility, value, projectDefaults);

  return (
    <div className="flex flex-col gap-2">
      {pickerSelection === null ? (
        <span className="text-xs text-muted-foreground">No providers available</span>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {hasProjectDefault && value === undefined ? (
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
            {...(!hasProjectDefault && value === undefined ? { triggerLabel: "Choose…" } : {})}
            getModelDisabledReason={(instanceId) =>
              keyProviderBlockMessage(eligibility, instanceId)
            }
            onInstanceModelChange={(instanceId, model) =>
              onChange(pickModelSelection(value ?? null, instanceId, model))
            }
          />
          {value !== undefined && activeProviderEntry ? (
            <TraitsPicker
              provider={activeProviderEntry.driverKind}
              models={activeProviderEntry.models}
              model={value.model}
              modelOptions={value.options ?? []}
              allowPromptInjectedEffort={false}
              disabled={disabled}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                onChange(createModelSelection(value.instanceId, value.model, options))
              }
            />
          ) : null}
          {value !== undefined && (hasProjectDefault || overrideWarning !== null) && !disabled ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => onChange(undefined)}>
              {hasProjectDefault ? "Use project default" : "Clear override"}
            </Button>
          ) : null}
        </div>
      )}
      {noEligibleProviders ? (
        <p role="status" className={WARNING_CLASSNAME}>
          No usage-billed provider is set up on this environment, so this key cannot run turns yet.
          Add an API key, Amazon Bedrock, or Google Vertex AI credential in{" "}
          <Link
            to="/settings/providers"
            search={{ environmentId }}
            className="font-medium underline underline-offset-2"
          >
            Settings → Providers
          </Link>
          .
        </p>
      ) : null}
      {overrideWarning !== null ? (
        <p role="status" className={WARNING_CLASSNAME}>
          {overrideWarning}
        </p>
      ) : null}
      {projectDefaultsWarning !== null ? (
        <p role="status" className={WARNING_CLASSNAME}>
          {projectDefaultsWarning}
        </p>
      ) : null}
      {eligibility.status === "error" ? (
        <p role="status" className="text-xs text-muted-foreground">
          Could not check which providers this key can use: {eligibility.message}
        </p>
      ) : null}
    </div>
  );
}
