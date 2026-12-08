import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ModelSelection, ProjectId } from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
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

/** True when every project has a default model, so a key needs no model override of its own. */
export function useHasProjectDefaultModels(
  environmentId: EnvironmentId,
  projectIds: ReadonlyArray<ProjectId>,
): boolean {
  const envSettings = useEnvironmentSettings(environmentId);
  return projectIds.every(
    (projectId) =>
      resolveProjectSettings(envSettings, projectId).settings.defaultModelSelection !== null,
  );
}

/**
 * The model override of an Environment API key. Without one, turns use each project's default
 * model; the picker offers the models of the first project in scope.
 */
export function KeyModelPicker({
  environmentId,
  projectIds,
  value,
  onChange,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly value: ModelSelection | undefined;
  readonly onChange: (value: ModelSelection | undefined) => void;
  readonly disabled: boolean;
}) {
  const messages = useMessages();
  const envSettings = useEnvironmentSettings(environmentId);
  const hasProjectDefault = useHasProjectDefaultModels(environmentId, projectIds);
  const projectId = projectIds[0] ?? null;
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

  if (pickerSelection === null) {
    return <span className="text-xs text-muted-foreground">No providers available</span>;
  }

  return (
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
      {hasProjectDefault && value !== undefined && !disabled ? (
        <Button type="button" size="xs" variant="ghost" onClick={() => onChange(undefined)}>
          Use project default
        </Button>
      ) : null}
    </div>
  );
}
