import { PluginViewPermissions } from "./PluginViewPermissions";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { getAddProjectInitialQuery } from "@t3tools/client-runtime/operations/projects";
import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import {
  appendBrowsePathSegment,
  hasTrailingPathSeparator,
} from "@t3tools/client-runtime/state/projects";
import {
  isFidePluginMarketplace,
  type EnvironmentId,
  type EnvironmentMachineKind,
  type FidePluginEntry,
  type FidePluginMarketplace,
  type FidePluginSkippedItem,
  type FidePluginSource,
  type FidePluginsExportBundleResult,
  type FidePluginsPrepareResult,
  type ProjectId,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";
import { CopyIcon, FolderIcon, GitBranchIcon, PlugIcon, SearchIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { getEnvironmentBrowsePlatform } from "~/components/CommandPalette.logic";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Label } from "~/components/ui/label";
import { RadioGroup } from "~/components/ui/radio-group";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Spinner } from "~/components/ui/spinner";
import { WizardFooter, WizardHeader, WizardSteps } from "~/components/ui/wizard";
import { cn } from "~/lib/utils";
import { useEnvironments } from "~/state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { FideCopyablePath } from "../FideCopyablePath";
import {
  discardCommand,
  exportBundleCommand,
  failureMessage,
  installCommand,
  pluginCommandOptions,
  prepareBundleCommand,
  prepareCommand,
  setToolEnabledCommand,
  setToolOverrideCommand,
} from "./pluginCommands";
import {
  buildInstallInputs,
  initialInstallDraft,
  pickDeclaredInputs,
  type InputDraftValue,
} from "./pluginInputs";
import { PluginInputsFields } from "./PluginInputsFields";
import { createInstallSession, type PrepareOutcome } from "./pluginInstallSession";
import { isUnsupportedPluginRpc, unsupportedPluginsText } from "./pluginScope";
import { commitDiffers, EXAMPLE_PLUGINS_URL, looksLikeUrl, shortCommit } from "./pluginSource";
import { PluginHooksList } from "./PluginHooksSection";
import { PluginSourceLink } from "./PluginSourceLink";

const BROWSE_SUGGESTION_LIMIT = 100;

type Project = { readonly id: ProjectId; readonly title: string };

export interface PluginInstallTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind?: EnvironmentMachineKind | undefined;
  readonly fideServer?: boolean | undefined;
  readonly projects: ReadonlyArray<Project>;
  /** The projects a new install starts on for. */
  readonly defaultProjectIds: ReadonlyArray<ProjectId>;
  /** Plugins currently installed on this environment, when loaded. */
  readonly installedPlugins?: ReadonlyArray<FidePluginEntry>;
}

export interface PluginCloneSource {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly machineKind?: EnvironmentMachineKind | undefined;
  readonly pluginName: string;
}

type WizardStage = "environment" | "source" | "review";
type SourceKind = "local-folder" | "other-environment" | "github";
type RemoteCloneMode = "plugins" | "folder";

interface ClonedOriginSummary {
  readonly environmentLabel: string;
  readonly kind: "plugin" | "folder";
  readonly detail: string;
  readonly hasTemplateInputs: boolean;
}

const OPTION_CARD_BASE =
  "flex w-full cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-55";

const optionCardClassName = (selected: boolean) =>
  cn(
    OPTION_CARD_BASE,
    selected
      ? "border-primary bg-background ring-2 ring-inset ring-primary/25 dark:border-transparent dark:bg-primary/10 dark:ring-1 dark:ring-primary/30"
      : "border-border bg-background hover:bg-muted/50 dark:border-transparent dark:bg-white/[0.035] dark:hover:bg-accent",
  );

function useEnvironmentFolderBrowser(
  environmentId: EnvironmentId | null,
  query: string,
  enabled: boolean,
) {
  const { environments } = useEnvironments();
  const environment =
    environmentId === null
      ? undefined
      : environments.find((candidate) => candidate.environmentId === environmentId);
  const access = useFilesystemReadAccess(environmentId);
  const trimmed = query.trim();
  const browsePath = getFilesystemBrowsePath(
    query,
    getEnvironmentBrowsePlatform(environment?.serverConfig?.environment.platform.os),
    access.canReadFiles,
  );
  const browseQuery = useEnvironmentQuery(
    enabled &&
      environmentId !== null &&
      browsePath.isBrowsing &&
      browsePath.directoryPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: browsePath.directoryPath },
        })
      : null,
  );
  const { visibleEntries, exactEntry } = filterFilesystemBrowseEntries(
    browseQuery.data?.entries ?? [],
    browsePath.filterQuery,
  );
  // A listing resolves `~/` and names the folder exactly; without one, only an absolute path is safe.
  const folder =
    environmentId === null
      ? null
      : (exactEntry?.fullPath ??
        (hasTrailingPathSeparator(trimmed) && browseQuery.data
          ? browseQuery.data.parentPath
          : isAbsolutePath(trimmed)
            ? trimmed
            : null));
  return {
    browsePath,
    browseQuery,
    visibleEntries,
    folder,
    parentPath: browsePath.canBrowseUp ? browsePath.parentPath : null,
    hiddenCount: Math.max(0, visibleEntries.length - BROWSE_SUGGESTION_LIMIT),
    canReadFiles: access.canReadFiles,
  };
}

/**
 * Multi-step plugin install & clone wizard (`WizardHeader` / `WizardSteps` / `WizardPanel` /
 * `WizardFooter`): choose target environment, pick source (local folder, another environment's
 * plugin or folder, or GitHub URL), then review permissions, inputs, and enabled projects.
 */
export function PluginInstallPage(props: {
  readonly target: PluginInstallTarget;
  /** Eligible target environments; defaults to `[target]`. */
  readonly targets?: readonly [PluginInstallTarget, ...PluginInstallTarget[]];
  /** Pre-selected target environment (e.g. from the active Settings filter). */
  readonly initialTargetId?: EnvironmentId;
  /** Connected environments available to clone from (may include ones outside the current scope). */
  readonly sourceEnvironments?: ReadonlyArray<PluginInstallTarget>;
  /** A GitHub URL to start from, to install what another environment already has. */
  readonly initialSource?: string;
  /** What another environment has installed, to point out when this fetch is a different commit. */
  readonly recorded?: { readonly source: FidePluginSource; readonly fromLabel: string };
  /** Fixed source environment and plugin when opened from "Clone to another environment…". */
  readonly cloneFrom?: PluginCloneSource;
  readonly onClose: () => void;
  readonly onInstalled: (pluginName: string, environmentId: EnvironmentId) => void;
}) {
  const targets = props.targets ?? ([props.target] as const);
  const sourcePool = props.sourceEnvironments ?? targets;
  const cloneFrom = props.cloneFrom;
  const { environments } = useEnvironments();

  const initialQueryFor = (environmentId: EnvironmentId) =>
    getAddProjectInitialQuery(
      environments.find((candidate) => candidate.environmentId === environmentId)?.serverConfig
        ?.settings.addProjectBaseDirectory,
    );

  const stages: readonly WizardStage[] =
    cloneFrom !== undefined ? ["environment", "review"] : ["environment", "source", "review"];

  const initialSelectedId: EnvironmentId | null =
    props.initialTargetId !== undefined &&
    targets.some((candidate) => candidate.environmentId === props.initialTargetId)
      ? props.initialTargetId
      : targets.length === 1
        ? targets[0].environmentId
        : null;

  const [stage, setStage] = useState<WizardStage>(stages[0]!);
  const [selectedTargetId, setSelectedTargetId] = useState<EnvironmentId | null>(initialSelectedId);

  const [sourceKind, setSourceKind] = useState<SourceKind>("github");
  const [githubUrl, setGithubUrl] = useState(() => props.initialSource ?? "");
  const [localFolderQuery, setLocalFolderQuery] = useState(() =>
    initialSelectedId !== null ? initialQueryFor(initialSelectedId) : "",
  );

  const [remoteEnvId, setRemoteEnvId] = useState<EnvironmentId | null>(null);
  const [remoteMode, setRemoteMode] = useState<RemoteCloneMode>("plugins");
  const [remotePluginName, setRemotePluginName] = useState<string | null>(null);
  const [remoteFolderQuery, setRemoteFolderQuery] = useState("");

  const [prepared, setPrepared] = useState<FidePluginsPrepareResult | null>(null);
  const [marketplace, setMarketplace] = useState<FidePluginMarketplace | null>(null);
  const [marketplaceQuery, setMarketplaceQuery] = useState("");
  const [selectedMarketplaceSource, setSelectedMarketplaceSource] = useState<string | null>(null);
  const [cloneBundle, setCloneBundle] = useState<FidePluginsExportBundleResult | null>(null);
  const [clonedOrigin, setClonedOrigin] = useState<ClonedOriginSummary | null>(null);
  const [enabledProjectIds, setEnabledProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [inputDraft, setInputDraft] = useState<Record<string, InputDraftValue>>({});
  const [showInputErrors, setShowInputErrors] = useState(false);
  const [problems, setProblems] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState<"prepare" | "install" | null>(null);

  const runPrepare = useAtomCommand(prepareCommand, pluginCommandOptions);
  const runExportBundle = useAtomCommand(exportBundleCommand, pluginCommandOptions);
  const runPrepareBundle = useAtomCommand(prepareBundleCommand, pluginCommandOptions);
  const runInstall = useAtomCommand(installCommand, pluginCommandOptions);
  const runDiscard = useAtomCommand(discardCommand);
  const runSetToolEnabled = useAtomCommand(setToolEnabledCommand, pluginCommandOptions);
  const runSetToolOverride = useAtomCommand(setToolOverrideCommand, pluginCommandOptions);

  const [session] = useState(() =>
    createInstallSession<string | FidePluginsExportBundleResult>({
      prepare: async (environmentId, source, signal) => {
        const outcome =
          typeof source === "string"
            ? await runPrepare({ environmentId, input: { source } }, { signal })
            : await runPrepareBundle(
                {
                  environmentId,
                  input: {
                    files: source.files,
                    ...(source.source === undefined ? {} : { source: source.source }),
                  },
                },
                { signal },
              );
        if (outcome._tag === "Success") {
          return isFidePluginMarketplace(outcome.value)
            ? { kind: "marketplace", marketplace: outcome.value }
            : { kind: "prepared", prepared: outcome.value };
        }
        if (isUnsupportedPluginRpc(outcome.cause)) return { kind: "unsupported" };
        return { kind: "failed", message: failureMessage(outcome) };
      },
      install: async (environmentId, input) => {
        const outcome = await runInstall({ environmentId, input });
        if (outcome._tag === "Success") return { kind: "installed" };
        return isUnsupportedPluginRpc(outcome.cause)
          ? { kind: "failed", message: "This environment does not support installing plugins." }
          : { kind: "failed", message: failureMessage(outcome) };
      },
      discard: async (environmentId, staged) => {
        await runDiscard({ environmentId, input: { staged } });
      },
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight fetches and discards staged checkouts on unmount
  useEffect(
    () => () => {
      void session.close();
    },
    [session],
  );

  const selectedTarget =
    selectedTargetId === null
      ? undefined
      : targets.find((candidate) => candidate.environmentId === selectedTargetId);

  const otherEnvironments =
    selectedTarget === undefined
      ? []
      : sourcePool.filter((candidate) => candidate.environmentId !== selectedTarget.environmentId);

  const activeRemoteEnv =
    otherEnvironments.find((candidate) => candidate.environmentId === remoteEnvId) ??
    otherEnvironments[0];

  const targetInstalledNames = new Set(
    (selectedTarget?.installedPlugins ?? []).map((plugin) => plugin.name),
  );
  const remoteInstalledPlugins = activeRemoteEnv?.installedPlugins ?? [];
  const validRemotePlugin =
    remotePluginName !== null &&
    !targetInstalledNames.has(remotePluginName) &&
    remoteInstalledPlugins.some((plugin) => plugin.name === remotePluginName)
      ? remotePluginName
      : null;

  const localBrowser = useEnvironmentFolderBrowser(
    selectedTarget?.environmentId ?? null,
    localFolderQuery,
    stage === "source" && sourceKind === "local-folder" && prepared === null,
  );
  const remoteBrowser = useEnvironmentFolderBrowser(
    activeRemoteEnv?.environmentId ?? null,
    remoteFolderQuery,
    stage === "source" &&
      sourceKind === "other-environment" &&
      remoteMode === "folder" &&
      prepared === null,
  );

  const clearMarketplace = () => {
    setMarketplace(null);
    setMarketplaceQuery("");
    setSelectedMarketplaceSource(null);
  };

  const selectTarget = (environmentId: EnvironmentId) => {
    setSelectedTargetId(environmentId);
    clearMarketplace();
    setProblems([]);
    setLocalFolderQuery(initialQueryFor(environmentId));
    if (remoteEnvId === environmentId) {
      setRemoteEnvId(null);
      setRemotePluginName(null);
      setRemoteFolderQuery("");
    }
  };

  const selectRemoteEnvironment = (env: PluginInstallTarget) => {
    setRemoteEnvId(env.environmentId);
    setRemotePluginName(null);
    setRemoteFolderQuery(initialQueryFor(env.environmentId));
    setRemoteMode((env.installedPlugins?.length ?? 0) > 0 ? "plugins" : "folder");
    setProblems([]);
  };

  const selectSourceKind = (kind: SourceKind) => {
    setSourceKind(kind);
    clearMarketplace();
    setProblems([]);
    if (kind === "local-folder" && selectedTarget !== undefined && localFolderQuery === "") {
      setLocalFolderQuery(initialQueryFor(selectedTarget.environmentId));
    }
    if (kind === "other-environment" && activeRemoteEnv !== undefined) {
      if (remoteEnvId !== activeRemoteEnv.environmentId) {
        selectRemoteEnvironment(activeRemoteEnv);
      } else if (remoteFolderQuery === "") {
        setRemoteFolderQuery(initialQueryFor(activeRemoteEnv.environmentId));
      }
    }
  };

  const runStagePrepare = async (
    target: PluginInstallTarget,
    request:
      | { readonly kind: "direct"; readonly source: string }
      | {
          readonly kind: "bundle-plugin";
          readonly sourceEnvId: EnvironmentId;
          readonly sourceEnvLabel: string;
          readonly pluginName: string;
        }
      | {
          readonly kind: "bundle-folder";
          readonly sourceEnvId: EnvironmentId;
          readonly sourceEnvLabel: string;
          readonly root: string;
        },
  ) => {
    if (busy !== null) return;
    setBusy("prepare");
    setProblems([]);

    let preparedSource: string | FidePluginsExportBundleResult;
    let exportedBundle: FidePluginsExportBundleResult | null = null;
    let origin: ClonedOriginSummary | null = null;

    if (request.kind === "direct") {
      preparedSource = request.source;
    } else {
      const exported = await runExportBundle({
        environmentId: request.sourceEnvId,
        input:
          request.kind === "bundle-plugin" ? { name: request.pluginName } : { root: request.root },
      });
      if (exported._tag === "Failure") {
        setBusy(null);
        setProblems([
          isUnsupportedPluginRpc(exported.cause)
            ? `${request.sourceEnvLabel} needs an updated Fide server to clone plugins.`
            : failureMessage(exported),
        ]);
        return;
      }
      exportedBundle = exported.value;
      preparedSource = exported.value;
      origin = {
        environmentLabel: request.sourceEnvLabel,
        kind: request.kind === "bundle-plugin" ? "plugin" : "folder",
        detail: request.kind === "bundle-plugin" ? request.pluginName : request.root,
        hasTemplateInputs: request.kind === "bundle-plugin",
      };
    }

    const outcomes = await session.prepare([target.environmentId], preparedSource);
    if (outcomes === null) return;
    setBusy(null);

    const outcome = outcomes[0]?.outcome;
    if (outcome === undefined) {
      setProblems(["Could not prepare the plugin."]);
      return;
    }
    if (outcome.kind === "marketplace") {
      setMarketplace(outcome.marketplace);
      setMarketplaceQuery("");
      const installable = outcome.marketplace.plugins.filter(
        (entry) => !targetInstalledNames.has(entry.name),
      );
      setSelectedMarketplaceSource(installable.length === 1 ? installable[0]!.source : null);
      return;
    }
    if (outcome.kind !== "prepared") {
      setProblems([problemText(outcome, target)]);
      return;
    }

    setPrepared(outcome.prepared);
    setCloneBundle(exportedBundle);
    setClonedOrigin(origin);
    setEnabledProjectIds(target.defaultProjectIds);
    setInputDraft(
      initialInstallDraft(
        outcome.prepared.definition.inputs,
        origin?.hasTemplateInputs ? exportedBundle?.inputs : undefined,
      ),
    );
    setShowInputErrors(false);
    setStage("review");
  };

  const resetReviewTo = (nextStage: "environment" | "source") => {
    void session.reset();
    setPrepared(null);
    setCloneBundle(null);
    setClonedOrigin(null);
    setInputDraft({});
    setShowInputErrors(false);
    setProblems([]);
    setStage(nextStage);
  };

  const close = () => {
    void session.close();
    props.onClose();
  };

  const validMarketplaceSource =
    marketplace !== null &&
    selectedMarketplaceSource !== null &&
    marketplace.plugins.some(
      (entry) =>
        entry.source === selectedMarketplaceSource && !targetInstalledNames.has(entry.name),
    )
      ? selectedMarketplaceSource
      : null;

  const trimmedGithubUrl = githubUrl.trim();
  const canSubmitSource =
    selectedTarget !== undefined &&
    busy === null &&
    (marketplace !== null
      ? validMarketplaceSource !== null
      : sourceKind === "github"
        ? looksLikeUrl(trimmedGithubUrl)
        : sourceKind === "local-folder"
          ? localBrowser.folder !== null
          : sourceKind === "other-environment" && activeRemoteEnv !== undefined
            ? remoteMode === "plugins"
              ? validRemotePlugin !== null
              : remoteBrowser.folder !== null
            : false);

  const handleNext = () => {
    if (busy !== null || selectedTarget === undefined) return;
    if (stage === "environment") {
      if (cloneFrom !== undefined) {
        void runStagePrepare(selectedTarget, {
          kind: "bundle-plugin",
          sourceEnvId: cloneFrom.environmentId,
          sourceEnvLabel: cloneFrom.environmentLabel,
          pluginName: cloneFrom.pluginName,
        });
        return;
      }
      setProblems([]);
      setStage("source");
      return;
    }
    if (stage === "source") {
      if (marketplace !== null) {
        if (validMarketplaceSource !== null) {
          void runStagePrepare(selectedTarget, { kind: "direct", source: validMarketplaceSource });
        }
        return;
      }
      if (sourceKind === "github" && looksLikeUrl(trimmedGithubUrl)) {
        void runStagePrepare(selectedTarget, { kind: "direct", source: trimmedGithubUrl });
      } else if (sourceKind === "local-folder" && localBrowser.folder !== null) {
        void runStagePrepare(selectedTarget, { kind: "direct", source: localBrowser.folder });
      } else if (sourceKind === "other-environment" && activeRemoteEnv !== undefined) {
        if (remoteMode === "plugins" && validRemotePlugin !== null) {
          void runStagePrepare(selectedTarget, {
            kind: "bundle-plugin",
            sourceEnvId: activeRemoteEnv.environmentId,
            sourceEnvLabel: activeRemoteEnv.label,
            pluginName: validRemotePlugin,
          });
        } else if (remoteMode === "folder" && remoteBrowser.folder !== null) {
          void runStagePrepare(selectedTarget, {
            kind: "bundle-folder",
            sourceEnvId: activeRemoteEnv.environmentId,
            sourceEnvLabel: activeRemoteEnv.label,
            root: remoteBrowser.folder,
          });
        }
      }
    }
  };

  const declaredInputSpecs = prepared?.definition.inputs ?? {};
  const hasInputs = Object.keys(declaredInputSpecs).length > 0;
  const builtInputs = buildInstallInputs(declaredInputSpecs, inputDraft);

  const handleInstall = async () => {
    if (busy !== null || selectedTarget === undefined || prepared === null) return;
    if (!builtInputs.ok) {
      setShowInputErrors(true);
      return;
    }
    setBusy("install");
    setProblems([]);
    const inputs = pickDeclaredInputs(prepared.definition.inputs, builtInputs.inputs);
    const report = await session.install(
      new Map([
        [
          selectedTarget.environmentId,
          {
            enabledProjectIds,
            ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
          },
        ],
      ]),
    );
    if (cloneBundle !== null && report.installed.includes(selectedTarget.environmentId)) {
      for (const toolName of cloneBundle.disabledTools ?? []) {
        await runSetToolEnabled({
          environmentId: selectedTarget.environmentId,
          input: { name: prepared.name, toolName, enabled: false },
        });
      }
      for (const [toolName, override] of Object.entries(cloneBundle.toolOverrides ?? {})) {
        if (override.description !== undefined) {
          await runSetToolOverride({
            environmentId: selectedTarget.environmentId,
            input: {
              name: prepared.name,
              toolName,
              description: override.description,
            },
          });
        }
      }
    }
    setBusy(null);
    if (report.failed.length === 0) {
      props.onInstalled(prepared.name, selectedTarget.environmentId);
      return;
    }
    setProblems(report.failed.map((entry) => entry.message));
  };

  const toggleProject = (projectId: ProjectId, on: boolean) =>
    setEnabledProjectIds((current) => {
      const rest = current.filter((id) => id !== projectId);
      return on ? [...rest, projectId] : rest;
    });

  const currentStepIndex = Math.max(0, stages.indexOf(stage));
  const stepLabels = stages.map((step) =>
    step === "environment" ? "Environment" : step === "source" ? "Source" : "Review",
  );
  const stepSummaries = stages.map((step) => {
    if (step === "environment") return selectedTarget?.label ?? null;
    if (step === "source") {
      if (marketplace !== null) return marketplace.name;
      if (sourceKind === "github") return "GitHub";
      if (sourceKind === "local-folder") return "Folder";
      if (sourceKind === "other-environment") return activeRemoteEnv?.label ?? "Clone";
    }
    return null;
  });

  const isCloning = cloneFrom !== undefined || clonedOrigin !== null;
  const headerTitle =
    stage === "review" && prepared !== null
      ? `${isCloning ? "Clone" : "Install"} ${prepared.name}${selectedTarget ? ` · ${selectedTarget.label}` : ""}`
      : cloneFrom !== undefined
        ? `Clone ${cloneFrom.pluginName}`
        : selectedTarget !== undefined && stage !== "environment"
          ? `Install a plugin · ${selectedTarget.label}`
          : "Install a plugin";

  const prepareBusyLabel =
    cloneFrom !== undefined || sourceKind === "other-environment"
      ? `Copying from ${cloneFrom?.environmentLabel ?? activeRemoteEnv?.label ?? "environment"}…`
      : sourceKind === "github"
        ? "Fetching from GitHub…"
        : "Reading folder…";

  return (
    <>
      <WizardHeader title={headerTitle}>
        <WizardSteps
          steps={stepLabels}
          currentStep={currentStepIndex}
          summaries={stepSummaries}
          isStepDisabled={(index) => index > currentStepIndex || busy !== null}
          onStepChange={(index) => {
            const targetStage = stages[index];
            if (targetStage === undefined || targetStage === stage || busy !== null) return;
            if (stage === "review" && (targetStage === "environment" || targetStage === "source")) {
              resetReviewTo(targetStage);
            } else if (targetStage === "environment") {
              setProblems([]);
              setStage("environment");
            }
          }}
        />
      </WizardHeader>

      <div
        data-slot="dialog-panel"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background/80 ring-1 ring-black/5 dark:bg-white/2 dark:ring-white/5"
      >
        <ScrollArea>
          <div className="px-6 py-5">
            {stage === "environment" ? (
              <EnvironmentStep
                targets={targets}
                selectedId={selectedTargetId}
                cloneFrom={cloneFrom}
                disabled={busy !== null}
                onSelect={selectTarget}
              />
            ) : stage === "source" && selectedTarget !== undefined ? (
              <SourceStep
                target={selectedTarget}
                sourceKind={sourceKind}
                onSelectSourceKind={selectSourceKind}
                githubUrl={githubUrl}
                onGithubUrlChange={(value) => {
                  setGithubUrl(value);
                  clearMarketplace();
                }}
                onLoadExamples={() => {
                  setGithubUrl(EXAMPLE_PLUGINS_URL);
                  clearMarketplace();
                  void runStagePrepare(selectedTarget, {
                    kind: "direct",
                    source: EXAMPLE_PLUGINS_URL,
                  });
                }}
                localFolderQuery={localFolderQuery}
                onLocalFolderQueryChange={(value) => {
                  setLocalFolderQuery(value);
                  clearMarketplace();
                }}
                localBrowser={localBrowser}
                otherEnvironments={otherEnvironments}
                activeRemoteEnv={activeRemoteEnv}
                onSelectRemoteEnv={selectRemoteEnvironment}
                remoteMode={remoteMode}
                onSelectRemoteMode={(mode) => {
                  setRemoteMode(mode);
                  setProblems([]);
                }}
                remotePluginName={validRemotePlugin}
                onSelectRemotePlugin={(name) => {
                  setRemotePluginName(name);
                  setProblems([]);
                }}
                targetInstalledNames={targetInstalledNames}
                remoteFolderQuery={remoteFolderQuery}
                onRemoteFolderQueryChange={setRemoteFolderQuery}
                remoteBrowser={remoteBrowser}
                marketplace={marketplace}
                marketplaceQuery={marketplaceQuery}
                onMarketplaceQueryChange={setMarketplaceQuery}
                selectedMarketplaceSource={validMarketplaceSource}
                onSelectMarketplaceSource={(source) => {
                  setSelectedMarketplaceSource(source);
                  setProblems([]);
                }}
                onClearMarketplace={() => {
                  clearMarketplace();
                  setProblems([]);
                }}
                disabled={busy !== null}
                onSubmit={handleNext}
              />
            ) : stage === "review" && prepared !== null && selectedTarget !== undefined ? (
              <ReviewStep
                target={selectedTarget}
                prepared={prepared}
                clonedOrigin={clonedOrigin}
                recorded={props.recorded}
                hasInputs={hasInputs}
                declaredInputSpecs={declaredInputSpecs}
                inputDraft={inputDraft}
                inputErrors={showInputErrors && !builtInputs.ok ? builtInputs.errors : {}}
                onInputChange={(key, value) =>
                  setInputDraft((current) => ({ ...current, [key]: value }))
                }
                enabledProjectIds={enabledProjectIds}
                onToggleProject={toggleProject}
                disabled={busy !== null}
              />
            ) : null}

            {busy === "prepare" ? (
              <p
                role="status"
                className="mt-4 flex items-center gap-2 text-xs text-muted-foreground"
              >
                <Spinner size="xs" />
                {prepareBusyLabel}
              </p>
            ) : null}

            {problems.length > 0 ? (
              <div
                role="alert"
                className="mt-4 space-y-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
              >
                {problems.map((problem) => (
                  <p key={problem}>{problem}</p>
                ))}
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </div>

      <WizardFooter>
        {currentStepIndex > 0 ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null}
            onClick={() => {
              if (stage === "source" && marketplace !== null) {
                clearMarketplace();
                setProblems([]);
                return;
              }
              const previousStage = stages[currentStepIndex - 1];
              if (previousStage === undefined) return;
              if (
                stage === "review" &&
                (previousStage === "environment" || previousStage === "source")
              ) {
                resetReviewTo(previousStage);
              } else {
                setProblems([]);
                setStage(previousStage);
              }
            }}
          >
            Back
          </Button>
        ) : null}
        <Button type="button" variant="outline" disabled={busy !== null} onClick={close}>
          Cancel
        </Button>
        {stage === "review" ? (
          <Button
            type="button"
            disabled={busy !== null || !builtInputs.ok}
            onClick={() => void handleInstall()}
          >
            {busy === "install"
              ? isCloning
                ? "Cloning…"
                : "Installing…"
              : isCloning
                ? "Clone"
                : "Install"}
          </Button>
        ) : (
          <Button
            type="button"
            disabled={
              busy !== null ||
              (stage === "environment" ? selectedTarget === undefined : !canSubmitSource)
            }
            onClick={handleNext}
          >
            {busy === "prepare" ? (cloneFrom !== undefined ? "Copying…" : "Checking…") : "Next"}
          </Button>
        )}
      </WizardFooter>
    </>
  );
}

function EnvironmentStep({
  targets,
  selectedId,
  cloneFrom,
  disabled,
  onSelect,
}: {
  readonly targets: readonly PluginInstallTarget[];
  readonly selectedId: EnvironmentId | null;
  readonly cloneFrom: PluginCloneSource | undefined;
  readonly disabled: boolean;
  readonly onSelect: (environmentId: EnvironmentId) => void;
}) {
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">
          {cloneFrom !== undefined
            ? `Which environment should receive ${cloneFrom.pluginName}?`
            : "Which environment should this plugin install to?"}
        </h3>
        <p className="text-xs text-muted-foreground">
          {cloneFrom !== undefined
            ? `Copies plugin files, non-sensitive inputs, and tool settings from ${cloneFrom.environmentLabel}. Secrets stay on ${cloneFrom.environmentLabel}.`
            : "Plugins install per environment. After installing, you can clone the plugin to other environments."}
        </p>
      </div>

      {cloneFrom !== undefined ? (
        <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <span>From</span>
          {cloneFrom.machineKind ? (
            <EnvironmentMachineIcon
              aria-hidden
              kind={cloneFrom.machineKind}
              className="size-3.5 shrink-0 text-foreground"
            />
          ) : null}
          <span className="font-medium text-foreground">{cloneFrom.environmentLabel}</span>
          <span>·</span>
          <span className="font-mono text-foreground">{cloneFrom.pluginName}</span>
        </div>
      ) : null}

      <RadioGroup
        aria-label="Target environment"
        value={selectedId}
        disabled={disabled}
        onValueChange={(value) => onSelect(value as EnvironmentId)}
      >
        {targets.map((target) => {
          const selected = target.environmentId === selectedId;
          const projectCount =
            target.projects.length === 0
              ? "No projects yet"
              : target.projects.length === 1
                ? "1 project"
                : `${target.projects.length} projects`;
          const pluginCount =
            target.installedPlugins === undefined
              ? null
              : target.installedPlugins.length === 0
                ? "No plugins"
                : target.installedPlugins.length === 1
                  ? "1 plugin"
                  : `${target.installedPlugins.length} plugins`;
          return (
            <RadioPrimitive.Root
              key={target.environmentId}
              value={target.environmentId}
              disabled={disabled}
              className={optionCardClassName(selected)}
            >
              {target.machineKind ? (
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={target.machineKind}
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    selected ? "text-primary" : "text-muted-foreground",
                  )}
                />
              ) : (
                <PlugIcon
                  aria-hidden
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    selected ? "text-primary" : "text-muted-foreground",
                  )}
                />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">
                  {target.label}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {pluginCount ? `${projectCount} · ${pluginCount}` : projectCount}
                </span>
              </span>
            </RadioPrimitive.Root>
          );
        })}
      </RadioGroup>
    </section>
  );
}

function SourceStep({
  target,
  sourceKind,
  onSelectSourceKind,
  githubUrl,
  onGithubUrlChange,
  onLoadExamples,
  localFolderQuery,
  onLocalFolderQueryChange,
  localBrowser,
  otherEnvironments,
  activeRemoteEnv,
  onSelectRemoteEnv,
  remoteMode,
  onSelectRemoteMode,
  remotePluginName,
  onSelectRemotePlugin,
  targetInstalledNames,
  remoteFolderQuery,
  onRemoteFolderQueryChange,
  remoteBrowser,
  marketplace,
  marketplaceQuery,
  onMarketplaceQueryChange,
  selectedMarketplaceSource,
  onSelectMarketplaceSource,
  onClearMarketplace,
  disabled,
  onSubmit,
}: {
  readonly target: PluginInstallTarget;
  readonly sourceKind: SourceKind;
  readonly onSelectSourceKind: (kind: SourceKind) => void;
  readonly githubUrl: string;
  readonly onGithubUrlChange: (value: string) => void;
  readonly onLoadExamples: () => void;
  readonly localFolderQuery: string;
  readonly onLocalFolderQueryChange: (value: string) => void;
  readonly localBrowser: ReturnType<typeof useEnvironmentFolderBrowser>;
  readonly otherEnvironments: ReadonlyArray<PluginInstallTarget>;
  readonly activeRemoteEnv: PluginInstallTarget | undefined;
  readonly onSelectRemoteEnv: (env: PluginInstallTarget) => void;
  readonly remoteMode: RemoteCloneMode;
  readonly onSelectRemoteMode: (mode: RemoteCloneMode) => void;
  readonly remotePluginName: string | null;
  readonly onSelectRemotePlugin: (name: string) => void;
  readonly targetInstalledNames: ReadonlySet<string>;
  readonly remoteFolderQuery: string;
  readonly onRemoteFolderQueryChange: (value: string) => void;
  readonly remoteBrowser: ReturnType<typeof useEnvironmentFolderBrowser>;
  readonly marketplace: FidePluginMarketplace | null;
  readonly marketplaceQuery: string;
  readonly onMarketplaceQueryChange: (value: string) => void;
  readonly selectedMarketplaceSource: string | null;
  readonly onSelectMarketplaceSource: (source: string) => void;
  readonly onClearMarketplace: () => void;
  readonly disabled: boolean;
  readonly onSubmit: () => void;
}) {
  const githubInputId = useId();
  const hasOtherEnvs = otherEnvironments.length > 0;
  const remotePlugins = activeRemoteEnv?.installedPlugins ?? [];

  if (marketplace !== null) {
    const needle = marketplaceQuery.trim().toLowerCase();
    const visiblePlugins =
      needle.length === 0
        ? marketplace.plugins
        : marketplace.plugins.filter(
            (entry) =>
              entry.name.toLowerCase().includes(needle) ||
              (entry.description?.toLowerCase().includes(needle) ?? false) ||
              (entry.category?.toLowerCase().includes(needle) ?? false) ||
              (entry.tags?.some((tag) => tag.toLowerCase().includes(needle)) ?? false),
          );
    const repoLabel =
      marketplace.source !== undefined
        ? `${marketplace.source.repository} · ${marketplace.manifestPath}`
        : marketplace.manifestPath;

    return (
      <section className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h3 className="truncate text-sm font-medium text-foreground">
              Choose a plugin from {marketplace.name}
            </h3>
            {marketplace.description ? (
              <p className="text-xs text-muted-foreground">{marketplace.description}</p>
            ) : null}
            <p className="font-mono text-2xs text-muted-foreground">
              {repoLabel} · {marketplace.plugins.length}{" "}
              {marketplace.plugins.length === 1 ? "plugin" : "plugins"}
            </p>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={onClearMarketplace}
          >
            Change source
          </Button>
        </div>

        {marketplace.plugins.length > 5 ? (
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              size="sm"
              placeholder="Filter plugins…"
              aria-label="Filter marketplace plugins"
              value={marketplaceQuery}
              disabled={disabled}
              onChange={(event) => onMarketplaceQueryChange(event.currentTarget.value)}
            />
          </InputGroup>
        ) : null}

        {visiblePlugins.length === 0 ? (
          <div className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-5 text-center text-xs text-muted-foreground">
            No plugins match “{marketplaceQuery.trim()}”.
          </div>
        ) : (
          <RadioGroup
            aria-label={`Plugins in ${marketplace.name}`}
            value={selectedMarketplaceSource}
            disabled={disabled}
            onValueChange={(value) => onSelectMarketplaceSource(value as string)}
          >
            {visiblePlugins.map((entry) => {
              const alreadyInstalled = targetInstalledNames.has(entry.name);
              const selected = !alreadyInstalled && selectedMarketplaceSource === entry.source;
              return (
                <RadioPrimitive.Root
                  key={`${entry.name}:${entry.source}`}
                  value={entry.source}
                  disabled={disabled || alreadyInstalled}
                  className={optionCardClassName(selected)}
                >
                  <PlugIcon
                    aria-hidden
                    className={cn(
                      "mt-0.5 size-4 shrink-0",
                      selected ? "text-primary" : "text-muted-foreground",
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {entry.name}
                      </span>
                      {entry.version ? (
                        <span className="text-xs text-muted-foreground">{entry.version}</span>
                      ) : null}
                      {entry.category ? (
                        <Badge size="sm" variant="outline">
                          {entry.category}
                        </Badge>
                      ) : null}
                      {alreadyInstalled ? (
                        <Badge size="sm" variant="outline">
                          Already on {target.label}
                        </Badge>
                      ) : null}
                    </span>
                    {entry.description ? (
                      <span className="line-clamp-2 block text-xs text-muted-foreground">
                        {entry.description}
                      </span>
                    ) : null}
                  </span>
                </RadioPrimitive.Root>
              );
            })}
          </RadioGroup>
        )}

        {marketplace.skippedCount > 0 ? (
          <p className="text-xs text-muted-foreground">
            Skipped {marketplace.skippedCount}{" "}
            {marketplace.skippedCount === 1 ? "entry" : "entries"} using unsupported source types.
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <section className="space-y-5">
      <div className="space-y-2.5">
        <h3 className="text-sm font-medium text-foreground">Where are you installing from?</h3>
        <RadioGroup
          aria-label="Plugin source"
          value={sourceKind}
          disabled={disabled}
          onValueChange={(value) => onSelectSourceKind(value as SourceKind)}
          className="grid grid-cols-1 sm:grid-cols-3"
        >
          <SourceOptionCard
            value="github"
            selected={sourceKind === "github"}
            disabled={disabled}
            icon={GitBranchIcon}
            title="GitHub repository"
            description="Paste a repo or folder URL"
          />
          <SourceOptionCard
            value="local-folder"
            selected={sourceKind === "local-folder"}
            disabled={disabled}
            icon={FolderIcon}
            title={`Folder on ${target.label}`}
            description="Browse or enter a path"
          />
          <SourceOptionCard
            value="other-environment"
            selected={sourceKind === "other-environment"}
            disabled={disabled || !hasOtherEnvs}
            icon={CopyIcon}
            title="Another environment"
            description={
              hasOtherEnvs ? "Clone a plugin or folder" : "Connect another environment first"
            }
          />
        </RadioGroup>
      </div>

      {sourceKind === "local-folder" ? (
        <FolderBrowserPanel
          label={`Folder path on ${target.label}`}
          query={localFolderQuery}
          onQueryChange={onLocalFolderQueryChange}
          browser={localBrowser}
          disabled={disabled}
          onSubmit={onSubmit}
        />
      ) : sourceKind === "other-environment" && activeRemoteEnv !== undefined ? (
        <div className="space-y-4">
          {otherEnvironments.length > 1 ? (
            <div className="space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">
                Source environment
              </span>
              <div className="flex flex-wrap gap-1.5">
                {otherEnvironments.map((env) => {
                  const active = env.environmentId === activeRemoteEnv.environmentId;
                  return (
                    <button
                      key={env.environmentId}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => onSelectRemoteEnv(env)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                      )}
                    >
                      {env.machineKind ? (
                        <EnvironmentMachineIcon
                          aria-hidden
                          kind={env.machineKind}
                          className="size-3.5 shrink-0"
                        />
                      ) : null}
                      <span className="truncate">{env.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>From</span>
              {activeRemoteEnv.machineKind ? (
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={activeRemoteEnv.machineKind}
                  className="size-3.5 shrink-0 text-foreground"
                />
              ) : null}
              <span className="font-medium text-foreground">{activeRemoteEnv.label}</span>
            </span>
            <div
              role="tablist"
              aria-label="Clone source type"
              className="inline-flex items-center gap-0.5 rounded-lg border border-border/60 bg-muted/50 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={remoteMode === "plugins"}
                disabled={disabled}
                onClick={() => onSelectRemoteMode("plugins")}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  remoteMode === "plugins"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Installed plugins
                {remotePlugins.length > 0 ? ` (${remotePlugins.length})` : ""}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={remoteMode === "folder"}
                disabled={disabled}
                onClick={() => onSelectRemoteMode("folder")}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  remoteMode === "folder"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Browse folder
              </button>
            </div>
          </div>

          {remoteMode === "plugins" ? (
            remotePlugins.length === 0 ? (
              <div className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-4 text-center text-xs text-muted-foreground">
                <p>No plugins are installed on {activeRemoteEnv.label}.</p>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onSelectRemoteMode("folder")}
                  className="mt-1.5 font-medium text-foreground underline underline-offset-4 hover:text-primary"
                >
                  Browse a folder on {activeRemoteEnv.label} instead
                </button>
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto pr-0.5">
                <RadioGroup
                  aria-label={`Plugins on ${activeRemoteEnv.label}`}
                  value={remotePluginName}
                  disabled={disabled}
                  onValueChange={(value) => onSelectRemotePlugin(value as string)}
                >
                  {remotePlugins.map((plugin) => {
                    const alreadyInstalled = targetInstalledNames.has(plugin.name);
                    const selected = !alreadyInstalled && remotePluginName === plugin.name;
                    const description =
                      plugin.definition.status === "ok"
                        ? plugin.definition.description
                        : plugin.definition.problem;
                    return (
                      <RadioPrimitive.Root
                        key={plugin.name}
                        value={plugin.name}
                        disabled={disabled || alreadyInstalled}
                        className={optionCardClassName(selected)}
                      >
                        <PlugIcon
                          aria-hidden
                          className={cn(
                            "mt-0.5 size-4 shrink-0",
                            selected ? "text-primary" : "text-muted-foreground",
                          )}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {plugin.name}
                            </span>
                            {plugin.version ? (
                              <span className="text-xs text-muted-foreground">
                                {plugin.version}
                              </span>
                            ) : null}
                            {alreadyInstalled ? (
                              <Badge size="sm" variant="outline">
                                Already on {target.label}
                              </Badge>
                            ) : null}
                          </span>
                          {description ? (
                            <span className="block truncate text-xs text-muted-foreground">
                              {description}
                            </span>
                          ) : null}
                        </span>
                      </RadioPrimitive.Root>
                    );
                  })}
                </RadioGroup>
              </div>
            )
          ) : (
            <FolderBrowserPanel
              label={`Folder path on ${activeRemoteEnv.label}`}
              helper={`Copies this plugin folder from ${activeRemoteEnv.label} to ${target.label}.`}
              query={remoteFolderQuery}
              onQueryChange={onRemoteFolderQueryChange}
              browser={remoteBrowser}
              disabled={disabled}
              onSubmit={onSubmit}
            />
          )}
        </div>
      ) : sourceKind === "github" ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <Label htmlFor={githubInputId}>GitHub URL</Label>
          <Input
            id={githubInputId}
            font="mono"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://github.com/owner/repo/tree/main/plugins/name"
            value={githubUrl}
            disabled={disabled}
            onChange={(event) => onGithubUrlChange(event.currentTarget.value)}
            autoFocus
          />
          <p className="text-xs text-muted-foreground">
            Paste a plugin folder URL or a repository with a{" "}
            <code className="font-mono">marketplace.json</code>. {target.label} fetches only the
            chosen plugin folder using its own GitHub sign-in when configured, and shows what it
            does before installing.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={onLoadExamples}
          >
            <PlugIcon aria-hidden />
            Browse example plugins
          </Button>
        </form>
      ) : null}
    </section>
  );
}

function SourceOptionCard({
  value,
  selected,
  disabled,
  icon: Icon,
  title,
  description,
}: {
  readonly value: SourceKind;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly icon: typeof FolderIcon;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <RadioPrimitive.Root
      value={value}
      disabled={disabled}
      className={cn(optionCardClassName(selected), "flex-col gap-2 py-3")}
    >
      <Icon
        aria-hidden
        className={cn("size-4 shrink-0", selected ? "text-primary" : "text-muted-foreground")}
      />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-foreground">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
    </RadioPrimitive.Root>
  );
}

function FolderBrowserPanel({
  label,
  helper,
  query,
  onQueryChange,
  browser,
  disabled,
  onSubmit,
}: {
  readonly label: string;
  readonly helper?: string;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly browser: ReturnType<typeof useEnvironmentFolderBrowser>;
  readonly disabled: boolean;
  readonly onSubmit: () => void;
}) {
  const inputId = useId();
  const rowClassName =
    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

  return (
    <div className="space-y-2.5">
      <form
        className="space-y-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <Label htmlFor={inputId}>{label}</Label>
        <Input
          id={inputId}
          font="mono"
          autoComplete="off"
          spellCheck={false}
          placeholder="/path/to/plugin"
          value={query}
          disabled={disabled}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          autoFocus
        />
        {helper ? <p className="text-xs text-muted-foreground">{helper}</p> : null}
      </form>

      <div className="flex max-h-52 flex-col overflow-y-auto rounded-lg border border-border/70 bg-muted/15 p-1.5">
        {browser.parentPath !== null ? (
          <button
            type="button"
            disabled={disabled}
            className={rowClassName}
            onClick={() => onQueryChange(browser.parentPath!)}
          >
            <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
            ..
          </button>
        ) : null}
        {browser.visibleEntries.slice(0, BROWSE_SUGGESTION_LIMIT).map((entry) => (
          <button
            key={entry.fullPath}
            type="button"
            disabled={disabled}
            className={rowClassName}
            onClick={() =>
              onQueryChange(appendBrowsePathSegment(browser.browsePath.directoryPath, entry.name))
            }
          >
            <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
        ))}
        {browser.browseQuery.error ? (
          <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">
            {browser.browseQuery.error}
          </p>
        ) : browser.browseQuery.isPending && browser.browseQuery.data === null ? (
          <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
            Loading folders…
          </p>
        ) : browser.hiddenCount > 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {browser.hiddenCount} more. Keep typing to narrow the list.
          </p>
        ) : !browser.canReadFiles ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            This connection cannot browse folders. Enter an absolute path.
          </p>
        ) : browser.visibleEntries.length === 0 && browser.parentPath === null ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Enter a folder path to browse.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ReviewStep({
  target,
  prepared,
  clonedOrigin,
  recorded,
  hasInputs,
  declaredInputSpecs,
  inputDraft,
  inputErrors,
  onInputChange,
  enabledProjectIds,
  onToggleProject,
  disabled,
}: {
  readonly target: PluginInstallTarget;
  readonly prepared: FidePluginsPrepareResult;
  readonly clonedOrigin: ClonedOriginSummary | null;
  readonly recorded: { readonly source: FidePluginSource; readonly fromLabel: string } | undefined;
  readonly hasInputs: boolean;
  readonly declaredInputSpecs: FidePluginsPrepareResult["definition"]["inputs"];
  readonly inputDraft: Record<string, InputDraftValue>;
  readonly inputErrors: Readonly<Record<string, string>>;
  readonly onInputChange: (key: string, value: InputDraftValue) => void;
  readonly enabledProjectIds: ReadonlyArray<ProjectId>;
  readonly onToggleProject: (projectId: ProjectId, enabled: boolean) => void;
  readonly disabled: boolean;
}) {
  const fetchedSource = prepared.source;
  const commitWarning =
    recorded !== undefined &&
    fetchedSource !== undefined &&
    commitDiffers(recorded.source, fetchedSource);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">{prepared.name}</span>
        {prepared.definition.version ? (
          <Badge size="sm" variant="outline">
            {prepared.definition.version}
          </Badge>
        ) : null}
        <span className="text-xs text-muted-foreground">
          Review what this plugin adds on {target.label}. Nothing is installed until you confirm.
        </span>
      </div>

      {commitWarning ? (
        <div className="rounded-lg border border-warning/40 bg-warning/5 px-3.5 py-2.5 text-xs text-warning">
          This is commit {shortCommit(fetchedSource)}, not {shortCommit(recorded.source)} as
          installed on {recorded.fromLabel}.
        </div>
      ) : null}

      <PluginReview prepared={prepared} clonedOrigin={clonedOrigin} />
      <PluginViewPermissions plugin={prepared.name} views={prepared.definition.views} />

      {hasInputs ? (
        <SettingsSection
          title="Configuration"
          description={
            clonedOrigin?.hasTemplateInputs
              ? Object.values(declaredInputSpecs).some((spec) => spec.sensitive === true)
                ? `Pre-filled from ${clonedOrigin.environmentLabel}. Secrets must be entered separately for ${target.label}.`
                : `Pre-filled from ${clonedOrigin.environmentLabel}.`
              : undefined
          }
        >
          <div className="px-3 py-3 sm:px-4">
            <PluginInputsFields
              environmentId={target.environmentId}
              specs={declaredInputSpecs}
              draft={inputDraft}
              errors={inputErrors}
              disabled={disabled}
              mode="install"
              onChange={onInputChange}
            />
          </div>
        </SettingsSection>
      ) : null}

      <SettingsSection title={`Turn on for projects on ${target.label}`}>
        {target.projects.length === 0 ? (
          <SettingsRow
            title="No projects yet"
            description={`${target.label} has no projects yet. You can turn the plugin on later.`}
          />
        ) : (
          target.projects.map((project) => (
            <label
              key={project.id}
              className="flex cursor-pointer items-center gap-2.5 px-3 py-2.5 text-sm text-foreground hover:bg-muted/40 sm:px-4"
            >
              <Checkbox
                checked={enabledProjectIds.includes(project.id)}
                disabled={disabled}
                onCheckedChange={(checked) => onToggleProject(project.id, checked === true)}
              />
              <span className="min-w-0 truncate">{project.title}</span>
            </label>
          ))
        )}
      </SettingsSection>
    </div>
  );
}

const problemText = (
  outcome: Exclude<PrepareOutcome, { kind: "prepared" | "marketplace" }>,
  target: PluginInstallTarget,
) => (outcome.kind === "failed" ? outcome.message : unsupportedPluginsText(target));

function PluginReview({
  prepared,
  clonedOrigin,
}: {
  readonly prepared: FidePluginsPrepareResult;
  readonly clonedOrigin: ClonedOriginSummary | null;
}) {
  const { definition } = prepared;
  const skipped = definition.skipped ?? [];
  const skippedByKind: ReadonlyArray<{
    readonly kind: FidePluginSkippedItem["kind"];
    readonly label: string;
    readonly items: ReadonlyArray<FidePluginSkippedItem>;
  }> = (
    [
      {
        kind: "mcp-server" as const,
        label: "MCP servers",
        items: skipped.filter((item) => item.kind === "mcp-server"),
      },
      {
        kind: "skill" as const,
        label: "Skills",
        items: skipped.filter((item) => item.kind === "skill"),
      },
      {
        kind: "unsupported-component" as const,
        label: "Unsupported",
        items: skipped.filter((item) => item.kind === "unsupported-component"),
      },
    ] satisfies ReadonlyArray<{
      readonly kind: FidePluginSkippedItem["kind"];
      readonly label: string;
      readonly items: ReadonlyArray<FidePluginSkippedItem>;
    }>
  ).filter((group) => group.items.length > 0);
  const skippedReasons = new Set(skipped.map((item) => item.reason));
  const advisoryWarnings = definition.warnings.filter(
    (warning) => ![...skippedReasons].some((reason) => warning.includes(reason)),
  );

  const sourceDescription: ReactNode =
    clonedOrigin !== null ? (
      <span className="block space-y-1">
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span>
            Cloned from{" "}
            <span className="font-medium text-foreground">{clonedOrigin.environmentLabel}</span>
          </span>
          {clonedOrigin.kind === "folder" ? (
            <FideCopyablePath path={clonedOrigin.detail} className="text-2xs" />
          ) : null}
        </span>
        {prepared.source !== undefined ? (
          <span className="block">
            <PluginSourceLink source={prepared.source} />
          </span>
        ) : null}
      </span>
    ) : prepared.source !== undefined ? (
      <PluginSourceLink source={prepared.source} />
    ) : "root" in prepared.install ? (
      <FideCopyablePath path={prepared.install.root} className="text-2xs" />
    ) : null;

  return (
    <div className="space-y-4">
      <SettingsGroup>
        {definition.executionTier !== undefined ? (
          <div className="flex flex-wrap items-center gap-2 px-3 py-3 text-xs text-muted-foreground sm:px-4">
            <Badge
              size="sm"
              variant={definition.executionTier === "local-code" ? "warning" : "outline"}
            >
              {definition.executionTier === "local-code" ? "Runs local code" : "No local code"}
            </Badge>
            <span>
              {definition.executionTier === "local-code"
                ? "Runs local commands or scripts on this environment."
                : "Skills and remote MCP servers only; no local commands or scripts."}
            </span>
          </div>
        ) : null}

        {definition.description ? (
          <div className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
            {definition.description}
          </div>
        ) : null}

        <SettingsRow title="Source" description={sourceDescription} />

        <div className="space-y-1.5 px-3 py-3 text-xs text-muted-foreground sm:px-4">
          <h3 className="text-sm font-medium text-foreground">Skills</h3>
          {definition.skills.length === 0 ? (
            <p>None.</p>
          ) : (
            <ul className="space-y-1">
              {definition.skills.map((skill) => (
                <li key={skill.name}>
                  <span className="font-mono text-foreground">
                    /{prepared.name}:{skill.name}
                  </span>{" "}
                  {skill.description}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-1.5 px-3 py-3 text-xs text-muted-foreground sm:px-4">
          <h3 className="text-sm font-medium text-foreground">MCP servers</h3>
          {definition.mcpServers.length === 0 ? (
            <p>None.</p>
          ) : (
            <ul className="space-y-1.5">
              {definition.mcpServers.map((server) => (
                <li key={server.name}>
                  <span className="text-foreground">{server.name}</span>{" "}
                  <span>
                    ({server.transport === "stdio" ? "runs on this environment" : "remote"})
                  </span>
                  {server.runs === undefined ? (
                    <p>This environment did not report what it runs.</p>
                  ) : (
                    <p className="break-all font-mono text-2xs">{server.runs}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {definition.hooks !== undefined && definition.hooks.length > 0 ? (
          <div className="space-y-2 px-3 py-3 text-xs text-muted-foreground sm:px-4">
            <h3 className="text-sm font-medium text-foreground">Hooks</h3>
            <p>
              Installing approves these hooks. Fide calls each tool when its event happens, sending
              the fields listed to that server.
            </p>
            <PluginHooksList hooks={definition.hooks} servers={definition.mcpServers} />
          </div>
        ) : null}
      </SettingsGroup>

      {skippedByKind.length > 0 || advisoryWarnings.length > 0 ? (
        <div className="space-y-2 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3 text-xs text-warning sm:px-4">
          {skippedByKind.length > 0 ? (
            <section className="space-y-1.5">
              <h3 className="text-xs font-medium">Skipped</h3>
              {skippedByKind.map((group) => (
                <div key={group.kind} className="space-y-0.5">
                  <p className="text-2xs font-medium">{group.label}</p>
                  <ul className="space-y-0.5">
                    {group.items.map((item) => (
                      <li key={`${item.kind}:${item.name}:${item.reason}`}>
                        <span className="font-mono">{item.name}</span>: {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          ) : null}

          {advisoryWarnings.length > 0 ? (
            <section className="space-y-0.5">
              {advisoryWarnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
