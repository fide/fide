import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ModelSelection, ScopedThreadRef } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { TimelineSystemDivider } from "~/components/chat/TimelineSystemDivider";
import { HandoffEndpoint } from "~/components/chat/V2LifecycleRow";
import { applyProviderInstanceSettings, deriveProviderInstanceEntries } from "~/providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useT3Imported } from "./FideT3ImportedLabel";
import type { importBoundary } from "./importBoundary";

function ImportModel({
  environmentId,
  model,
}: {
  environmentId: EnvironmentId;
  model: ModelSelection;
}) {
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const entries = deriveProviderInstanceEntries(providers);
  return (
    <span className="inline-flex min-w-0 items-center">
      (
      <HandoffEndpoint
        entries={settings ? applyProviderInstanceSettings(entries, settings, null) : entries}
        instanceId={model.instanceId}
        model={model.model}
      />
      )
    </span>
  );
}

export function FideImportDivider({
  threadRef,
  boundary,
  children,
}: {
  threadRef: ScopedThreadRef;
  boundary: NonNullable<ReturnType<typeof importBoundary>>;
  children?: ReactNode;
}) {
  if (!useT3Imported(threadRef)) return children ?? null;
  return (
    <>
      <TimelineSystemDivider
        label="Imported from T3 Code → Fide"
        showDetailSeparator={false}
        detail={
          boundary.model && (
            <ImportModel environmentId={threadRef.environmentId} model={boundary.model} />
          )
        }
      />
      {boundary.replace ? null : children}
    </>
  );
}
