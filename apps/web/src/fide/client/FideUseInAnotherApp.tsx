import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { useAtomValue } from "@effect/atom-react";
import {
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type FideClientListResult,
  type FideCreateEnvironmentApiKeyScope,
  type FideProjectA2ACard,
  type ProjectId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { BotIcon, Code2Icon, FolderIcon, MonitorIcon, PlugIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
import { useAccessEnvironment } from "~/components/settings/useAccessEnvironment";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { DialogPopup } from "~/components/ui/dialog";
import { RadioGroup } from "~/components/ui/radio-group";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { WizardFooter, WizardHeader, WizardSteps } from "~/components/ui/wizard";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";

import {
  FideClientConfigureStep,
  FideClientConnectStep,
  useClientAccessText,
  type CreatedKeySecret,
} from "./FideClientSettings";
import { clientAccessList } from "./clientCommands";
import {
  resolveSdkTargets,
  resolveSelectedEnvironmentId,
  resolveSelectedProjectId,
  selectClientProjects,
  type ClientProjectTarget,
  type SdkProjectScopeMode,
  type UseInAnotherAppMethod,
} from "./clientSettings.logic";

type WizardStage = "target" | "mcp" | "configure" | "connect";

const OPTION_CARD_BASE =
  "flex w-full cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-55";

const optionCardClassName = (selected: boolean) =>
  cn(
    OPTION_CARD_BASE,
    selected
      ? "border-primary bg-background ring-2 ring-inset ring-primary/25 dark:border-transparent dark:bg-primary/10 dark:ring-1 dark:ring-primary/30"
      : "border-border bg-background hover:bg-muted/50 dark:border-transparent dark:bg-white/[0.035] dark:hover:bg-accent",
  );

/** Skeleton matching the MCP app picker while reachability is being checked. */
export function FideMcpCheckingSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-4">
      <span className="sr-only">Checking Fide Connect…</span>
      <Skeleton className="h-4 w-44" />
      <div className="grid gap-2.5 sm:grid-cols-2">
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            className="flex items-center gap-3 rounded-xl border border-border/60 bg-card/50 p-3.5"
          >
            <Skeleton shape="card" className="size-9 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Fixed-height multi-step wizard for "Use Fide in another app" (MCP, A2A, SDK), modeled on the
 * Settings → Tools plugin install wizard (`max-w-3xl sm:h-[min(42rem,calc(100dvh-4rem))]`).
 */
export function FideUseInAnotherApp({
  requestedEnvironmentId,
  requestedProjectId,
  onClose,
  renderMcp,
}: {
  readonly requestedEnvironmentId: EnvironmentId | null;
  readonly requestedProjectId: ProjectId | null;
  readonly onClose: () => void;
  readonly renderMcp: (args: {
    readonly environment: EnvironmentPresentation;
    readonly label: string;
    readonly onBackToTarget: () => void;
  }) => ReactNode;
}) {
  const { candidates } = useAccessEnvironment(requestedEnvironmentId);
  const allProjects = useProjects();

  const [stage, setStage] = useState<WizardStage>("target");
  const [pickedEnvironmentId, setPickedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [method, setMethod] = useState<UseInAnotherAppMethod | null>(null);
  const [pickedProjectId, setPickedProjectId] = useState<ProjectId | null>(null);
  const [sdkScopeMode, setSdkScopeMode] = useState<SdkProjectScopeMode>(
    requestedProjectId !== null ? "selected" : "all",
  );
  const [pickedSdkProjectIds, setPickedSdkProjectIds] = useState<ReadonlyArray<ProjectId> | null>(
    null,
  );
  // A key secret is shown once, so it lives here, tagged with the setup it was created for.
  const [createdKey, setCreatedKey] = useState<{
    readonly stepKey: string;
    readonly key: CreatedKeySecret;
  } | null>(null);

  const selectedEnvironmentId = resolveSelectedEnvironmentId(
    candidates,
    pickedEnvironmentId,
    requestedEnvironmentId,
  );
  const selectedEnvironment =
    selectedEnvironmentId === null
      ? null
      : (candidates.find((candidate) => candidate.environmentId === selectedEnvironmentId) ?? null);
  const selectedEnvironmentLabel =
    selectedEnvironment === null
      ? null
      : settingsScopeEnvironmentLabel(selectedEnvironment, candidates);

  const environmentProjects =
    selectedEnvironmentId === null ? [] : selectClientProjects(allProjects, selectedEnvironmentId);
  const effectiveRequestedProjectId =
    selectedEnvironmentId !== null && selectedEnvironmentId === requestedEnvironmentId
      ? requestedProjectId
      : null;
  const selectedProjectId = resolveSelectedProjectId(
    environmentProjects,
    pickedProjectId,
    effectiveRequestedProjectId,
  );
  const selectedProject =
    selectedProjectId === null
      ? null
      : (environmentProjects.find((project) => project.projectId === selectedProjectId) ?? null);

  const resolvedSdk = resolveSdkTargets(
    environmentProjects,
    sdkScopeMode,
    pickedSdkProjectIds,
    effectiveRequestedProjectId,
  );

  const selectEnvironment = (environmentId: EnvironmentId) => {
    setPickedEnvironmentId(environmentId);
    setPickedProjectId(null);
    setPickedSdkProjectIds(null);
  };

  const toggleSdkProject = (projectId: ProjectId) => {
    const current = new Set(resolvedSdk.selectedProjectIds);
    if (current.has(projectId)) {
      current.delete(projectId);
    } else {
      current.add(projectId);
    }
    setPickedSdkProjectIds([...current]);
  };

  const isFideServer =
    selectedEnvironment?.serverConfig?.environment.capabilities.fideServer === true;
  const effectiveMethod: UseInAnotherAppMethod | null =
    selectedEnvironment !== null && !isFideServer && (method === "a2a" || method === "sdk")
      ? null
      : method;

  const hostedApproval =
    selectedEnvironment?.serverConfig?.environment.capabilities.mcpHostedApproval === true;
  const targetStepLabels =
    effectiveMethod === "mcp"
      ? hostedApproval
        ? ["Target", "App", "Connect"]
        : ["Target", "App", "Access", "Connect"]
      : effectiveMethod === "a2a" || effectiveMethod === "sdk"
        ? ["Target", "Configure", "Connect"]
        : ["Target", "Setup", "Connect"];

  const projectCountByEnv = new Map<EnvironmentId, number>();
  for (const project of allProjects) {
    if (project.isScratch === true) continue;
    projectCountByEnv.set(
      project.environmentId,
      (projectCountByEnv.get(project.environmentId) ?? 0) + 1,
    );
  }

  const activeClientTarget: ClientProjectTarget | null =
    effectiveMethod === "sdk" ? (resolvedSdk.targets[0] ?? null) : selectedProject;
  const activeClientTargets: ReadonlyArray<ClientProjectTarget> =
    effectiveMethod === "sdk"
      ? resolvedSdk.targets
      : selectedProject !== null
        ? [selectedProject]
        : [];
  const activeClientKeyScope: FideCreateEnvironmentApiKeyScope | undefined =
    effectiveMethod === "sdk" ? (resolvedSdk.keyScope ?? undefined) : undefined;

  const handleAdvanceFromTarget = () => {
    if (selectedEnvironment === null || effectiveMethod === null) return;
    if (effectiveMethod === "mcp") {
      setStage("mcp");
      return;
    }
    if (activeClientTarget !== null && activeClientTargets.length > 0) {
      setStage("configure");
    }
  };

  const sdkScopeSummary =
    sdkScopeMode === "all"
      ? "All projects"
      : resolvedSdk.targets.length === 1
        ? resolvedSdk.targets[0]!.title
        : `${resolvedSdk.targets.length} projects`;

  const clientScopeLabel =
    effectiveMethod === "sdk" ? sdkScopeSummary : (selectedProject?.title ?? null);

  const clientTitle =
    clientScopeLabel !== null && selectedEnvironmentLabel !== null
      ? `${effectiveMethod === "a2a" ? "Connect via A2A" : "Connect with Client SDK"} · ${clientScopeLabel}`
      : "Use Fide in another app";

  const clientStepIndex = stage === "connect" ? 2 : 1;
  const clientStepSummaries = [
    selectedEnvironmentLabel && clientScopeLabel
      ? `${selectedEnvironmentLabel} · ${clientScopeLabel}`
      : null,
    effectiveMethod === "a2a" ? "A2A" : "SDK",
    null,
  ];

  const needsClientAccess =
    stage === "target" &&
    selectedEnvironment !== null &&
    isFideServer &&
    selectedEnvironment.connection.phase === "connected" &&
    (effectiveMethod === "a2a" || effectiveMethod === "sdk");

  const clientStepKey =
    effectiveMethod === "sdk"
      ? `${selectedEnvironment?.environmentId ?? ""}:sdk:${sdkScopeMode}:${activeClientTargets.map((item) => item.projectId).join(",")}`
      : `${selectedEnvironment?.environmentId ?? ""}:${selectedProject?.projectId ?? ""}:a2a`;

  return (
    <DialogPopup className="max-w-3xl sm:h-[min(42rem,calc(100dvh-4rem))]">
      <div className="flex min-h-0 flex-1 flex-col overflow-x-clip [&>[data-slot=dialog-panel]]:flex-1">
        {stage === "mcp" && selectedEnvironment !== null && selectedEnvironmentLabel !== null ? (
          renderMcp({
            environment: selectedEnvironment,
            label: selectedEnvironmentLabel,
            onBackToTarget: () => setStage("target"),
          })
        ) : (stage === "configure" || stage === "connect") &&
          selectedEnvironment !== null &&
          selectedEnvironmentLabel !== null &&
          activeClientTarget !== null &&
          (effectiveMethod === "a2a" || effectiveMethod === "sdk") ? (
          <>
            <WizardHeader title={clientTitle}>
              <WizardSteps
                steps={["Target", "Configure", "Connect"]}
                currentStep={clientStepIndex}
                summaries={clientStepSummaries}
                isStepDisabled={(index) => index > clientStepIndex}
                onStepChange={(index) => {
                  if (index === 0) setStage("target");
                  else if (index === 1) setStage("configure");
                }}
              />
            </WizardHeader>
            {stage === "configure" ? (
              <FideClientConfigureStep
                key={clientStepKey}
                environment={selectedEnvironment}
                environmentLabel={selectedEnvironmentLabel}
                target={activeClientTarget}
                targets={effectiveMethod === "sdk" ? activeClientTargets : undefined}
                keyScope={activeClientKeyScope}
                surface={effectiveMethod}
                onBack={() => setStage("target")}
                onCancel={onClose}
                onContinue={() => setStage("connect")}
                onKeyCreated={(key) => setCreatedKey({ stepKey: clientStepKey, key })}
              />
            ) : (
              <FideClientConnectStep
                key={clientStepKey}
                environment={selectedEnvironment}
                target={activeClientTarget}
                targets={effectiveMethod === "sdk" ? activeClientTargets : undefined}
                keyScope={activeClientKeyScope}
                surface={effectiveMethod}
                newKey={createdKey?.stepKey === clientStepKey ? createdKey.key : null}
                onBack={() => setStage("configure")}
                onDone={onClose}
              />
            )}
          </>
        ) : needsClientAccess ? (
          <TargetStageWithClientAccess
            candidates={candidates}
            selectedEnvironment={selectedEnvironment}
            selectedEnvironmentLabel={selectedEnvironmentLabel ?? selectedEnvironment.label}
            projectCountByEnv={projectCountByEnv}
            method={effectiveMethod}
            projects={environmentProjects}
            selectedProjectId={selectedProjectId}
            sdkScopeMode={sdkScopeMode}
            selectedSdkProjectIds={resolvedSdk.selectedProjectIds}
            canAdvanceSdk={resolvedSdk.targets.length > 0}
            stepLabels={targetStepLabels}
            onSelectEnvironment={selectEnvironment}
            onSelectMethod={setMethod}
            onSelectProject={setPickedProjectId}
            onSelectSdkScopeMode={setSdkScopeMode}
            onToggleSdkProject={toggleSdkProject}
            onCancel={onClose}
            onNext={handleAdvanceFromTarget}
          />
        ) : (
          <TargetStageLayout
            candidates={candidates}
            selectedEnvironment={selectedEnvironment}
            selectedEnvironmentLabel={selectedEnvironmentLabel}
            projectCountByEnv={projectCountByEnv}
            method={effectiveMethod}
            projects={environmentProjects}
            selectedProjectId={selectedProjectId}
            sdkScopeMode={sdkScopeMode}
            selectedSdkProjectIds={resolvedSdk.selectedProjectIds}
            canAdvanceSdk={resolvedSdk.targets.length > 0}
            accessResult={null}
            stepLabels={targetStepLabels}
            onSelectEnvironment={selectEnvironment}
            onSelectMethod={setMethod}
            onSelectProject={setPickedProjectId}
            onSelectSdkScopeMode={setSdkScopeMode}
            onToggleSdkProject={toggleSdkProject}
            onCancel={onClose}
            onNext={handleAdvanceFromTarget}
          />
        )}
      </div>
    </DialogPopup>
  );
}

function TargetStageWithClientAccess(props: {
  readonly candidates: ReadonlyArray<EnvironmentPresentation>;
  readonly selectedEnvironment: EnvironmentPresentation;
  readonly selectedEnvironmentLabel: string;
  readonly projectCountByEnv: ReadonlyMap<EnvironmentId, number>;
  readonly method: "a2a" | "sdk";
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly selectedProjectId: ProjectId | null;
  readonly sdkScopeMode: SdkProjectScopeMode;
  readonly selectedSdkProjectIds: ReadonlyArray<ProjectId>;
  readonly canAdvanceSdk: boolean;
  readonly stepLabels: readonly string[];
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onSelectMethod: (method: UseInAnotherAppMethod) => void;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onSelectSdkScopeMode: (mode: SdkProjectScopeMode) => void;
  readonly onToggleSdkProject: (projectId: ProjectId) => void;
  readonly onCancel: () => void;
  readonly onNext: () => void;
}) {
  const accessResult = useAtomValue(
    clientAccessList({ environmentId: props.selectedEnvironment.environmentId, input: {} }),
  );
  return <TargetStageLayout {...props} accessResult={accessResult} />;
}

function TargetStageLayout({
  candidates,
  selectedEnvironment,
  selectedEnvironmentLabel,
  projectCountByEnv,
  method,
  projects,
  selectedProjectId,
  sdkScopeMode,
  selectedSdkProjectIds,
  canAdvanceSdk,
  accessResult,
  stepLabels,
  onSelectEnvironment,
  onSelectMethod,
  onSelectProject,
  onSelectSdkScopeMode,
  onToggleSdkProject,
  onCancel,
  onNext,
}: {
  readonly candidates: ReadonlyArray<EnvironmentPresentation>;
  readonly selectedEnvironment: EnvironmentPresentation | null;
  readonly selectedEnvironmentLabel: string | null;
  readonly projectCountByEnv: ReadonlyMap<EnvironmentId, number>;
  readonly method: UseInAnotherAppMethod | null;
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly selectedProjectId: ProjectId | null;
  readonly sdkScopeMode: SdkProjectScopeMode;
  readonly selectedSdkProjectIds: ReadonlyArray<ProjectId>;
  readonly canAdvanceSdk: boolean;
  readonly accessResult: AsyncResult.AsyncResult<FideClientListResult, unknown> | null;
  readonly stepLabels: readonly string[];
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onSelectMethod: (method: UseInAnotherAppMethod) => void;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onSelectSdkScopeMode: (mode: SdkProjectScopeMode) => void;
  readonly onToggleSdkProject: (projectId: ProjectId) => void;
  readonly onCancel: () => void;
  readonly onNext: () => void;
}) {
  const messages = useMessages();
  const isProjectMethod = method === "a2a" || method === "sdk";
  const clientApiFailed = accessResult !== null && AsyncResult.isFailure(accessResult);
  const a2aCardsByProject =
    accessResult !== null && AsyncResult.isSuccess(accessResult)
      ? new Map(accessResult.value.a2aCards.map((card) => [card.projectId, card]))
      : null;

  const canAdvance =
    selectedEnvironment !== null &&
    method !== null &&
    (method === "mcp" ||
      (selectedEnvironment.connection.phase === "connected" &&
        !clientApiFailed &&
        (method === "sdk" ? canAdvanceSdk : selectedProjectId !== null)));

  const selectedMachineKind =
    selectedEnvironment === null
      ? null
      : resolveEnvironmentMachineKind(selectedEnvironment.serverConfig);

  const selectedEnvStatus =
    selectedEnvironment === null
      ? null
      : selectedEnvironment.connection.phase === "connected"
        ? (() => {
            const count = projectCountByEnv.get(selectedEnvironment.environmentId) ?? 0;
            return count === 0 ? "No projects" : count === 1 ? "1 project" : `${count} projects`;
          })()
        : connectionStatusTitle(selectedEnvironment.connection, messages);

  return (
    <>
      <WizardHeader title="Use Fide in another app">
        <WizardSteps steps={stepLabels} currentStep={0} isStepDisabled={(index) => index > 0} />
      </WizardHeader>

      <div
        data-slot="dialog-panel"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background/80 ring-1 ring-black/5 dark:bg-white/2 dark:ring-white/5"
      >
        <ScrollArea>
          <div className="space-y-5 px-6 py-5">
            <section className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-2">
                {selectedMachineKind ? (
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={selectedMachineKind}
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <MonitorIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="text-xs font-medium text-muted-foreground">Environment</span>
              </div>
              {candidates.length === 0 ? (
                <span className="text-xs text-muted-foreground">
                  Connect to an environment first.
                </span>
              ) : candidates.length === 1 && selectedEnvironment !== null ? (
                <div className="flex min-w-0 items-center gap-2 text-xs">
                  <span className="truncate font-medium text-foreground">
                    {selectedEnvironmentLabel}
                  </span>
                  {selectedEnvStatus ? (
                    <span className="shrink-0 text-muted-foreground">· {selectedEnvStatus}</span>
                  ) : null}
                </div>
              ) : (
                <div className="sm:w-64">
                  <Select
                    value={selectedEnvironment?.environmentId ?? null}
                    onValueChange={(value) => {
                      if (value) onSelectEnvironment(value as EnvironmentId);
                    }}
                  >
                    <SelectTrigger aria-label="Target environment" size="sm">
                      <SelectValue placeholder="Choose an environment…">
                        {selectedEnvironmentLabel ?? "Choose an environment…"}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {candidates.map((environment) => {
                        const label = settingsScopeEnvironmentLabel(environment, candidates);
                        const count = projectCountByEnv.get(environment.environmentId) ?? 0;
                        const projectLabel =
                          count === 0
                            ? "No projects"
                            : count === 1
                              ? "1 project"
                              : `${count} projects`;
                        const statusLabel =
                          environment.connection.phase === "connected"
                            ? projectLabel
                            : connectionStatusTitle(environment.connection, messages);
                        return (
                          <SelectItem
                            key={environment.environmentId}
                            value={environment.environmentId}
                          >
                            {label} ({statusLabel})
                          </SelectItem>
                        );
                      })}
                    </SelectPopup>
                  </Select>
                </div>
              )}
            </section>

            <section className="space-y-2.5">
              <div className="space-y-0.5">
                <h3 className="text-sm font-medium text-foreground">How do you want to connect?</h3>
                <p className="text-xs text-muted-foreground">
                  {selectedEnvironment === null ||
                  selectedEnvironment.serverConfig?.environment.capabilities.fideServer === true
                    ? "MCP and Client SDK can cover one, several, or all projects; A2A publishes an Agent Card for one project."
                    : "Connect an AI app to this environment over MCP."}
                </p>
              </div>
              <RadioGroup
                aria-label="Connection method"
                value={method}
                onValueChange={(value) => onSelectMethod(value as UseInAnotherAppMethod)}
                className={cn(
                  "grid grid-cols-1",
                  selectedEnvironment === null ||
                    selectedEnvironment.serverConfig?.environment.capabilities.fideServer === true
                    ? "sm:grid-cols-3"
                    : undefined,
                )}
              >
                <MethodOptionCard
                  value="mcp"
                  selected={method === "mcp"}
                  icon={PlugIcon}
                  title="MCP"
                  description="Claude, ChatGPT, Cursor, or another MCP app"
                />
                {selectedEnvironment === null ||
                selectedEnvironment.serverConfig?.environment.capabilities.fideServer === true ? (
                  <>
                    <MethodOptionCard
                      value="sdk"
                      selected={method === "sdk"}
                      icon={Code2Icon}
                      title="Client SDK"
                      description="@fide-work/client HTTP & SSE API"
                    />
                    <MethodOptionCard
                      value="a2a"
                      selected={method === "a2a"}
                      icon={BotIcon}
                      title="A2A"
                      description="A2A v1.0 Agent Card at /a2a/<project>"
                    />
                  </>
                ) : null}
              </RadioGroup>
            </section>

            {isProjectMethod && selectedEnvironment !== null ? (
              method === "sdk" ? (
                <SdkScopeSection
                  environment={selectedEnvironment}
                  environmentLabel={selectedEnvironmentLabel ?? selectedEnvironment.label}
                  projects={projects}
                  scopeMode={sdkScopeMode}
                  selectedProjectIds={selectedSdkProjectIds}
                  accessResult={accessResult}
                  onSelectScopeMode={onSelectSdkScopeMode}
                  onToggleProject={onToggleSdkProject}
                />
              ) : (
                <A2aProjectTargetSection
                  environment={selectedEnvironment}
                  environmentLabel={selectedEnvironmentLabel ?? selectedEnvironment.label}
                  projects={projects}
                  selectedProjectId={selectedProjectId}
                  accessResult={accessResult}
                  a2aCardsByProject={a2aCardsByProject}
                  onSelectProject={onSelectProject}
                />
              )
            ) : method === "mcp" && selectedEnvironmentLabel !== null ? (
              <p className="text-xs text-muted-foreground">
                {selectedEnvironment?.serverConfig?.environment.capabilities.fideServer === true ? (
                  <>
                    MCP connects to{" "}
                    <span className="font-medium text-foreground">{selectedEnvironmentLabel}</span>{" "}
                    via <code className="font-mono">/mcp</code>. Choose All projects or specific
                    projects when approving access.
                  </>
                ) : (
                  <>
                    MCP connects to all projects on{" "}
                    <span className="font-medium text-foreground">{selectedEnvironmentLabel}</span>.
                  </>
                )}
              </p>
            ) : null}
          </div>
        </ScrollArea>
      </div>

      <WizardFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" disabled={!canAdvance} onClick={onNext}>
          Next
        </Button>
      </WizardFooter>
    </>
  );
}

function SdkScopeSection({
  environment,
  environmentLabel,
  projects,
  scopeMode,
  selectedProjectIds,
  accessResult,
  onSelectScopeMode,
  onToggleProject,
}: {
  readonly environment: EnvironmentPresentation;
  readonly environmentLabel: string;
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly scopeMode: SdkProjectScopeMode;
  readonly selectedProjectIds: ReadonlyArray<ProjectId>;
  readonly accessResult: AsyncResult.AsyncResult<FideClientListResult, unknown> | null;
  readonly onSelectScopeMode: (mode: SdkProjectScopeMode) => void;
  readonly onToggleProject: (projectId: ProjectId) => void;
}) {
  const accessText = useClientAccessText(environment);
  const selectedSet = new Set(selectedProjectIds);
  const projectCountText = projects.length === 1 ? "1 project" : `${projects.length} projects`;

  return (
    <section className="space-y-3">
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium text-foreground">Which projects can this app access?</h3>
        <p className="text-xs text-muted-foreground">
          Your backend holds one Client SDK key for the selected scope and mints per-thread browser
          tokens. The Client SDK has no per-project switch.
        </p>
      </div>

      {environment.connection.phase !== "connected" ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          Connect to {environmentLabel} first to configure the Client SDK.
        </p>
      ) : accessResult !== null && AsyncResult.isFailure(accessResult) ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          {accessText(accessResult.cause)}
        </p>
      ) : projects.length === 0 ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          No projects on {environmentLabel}. Add a project there to configure the Client SDK.
        </p>
      ) : (
        <>
          <RadioGroup
            aria-label="Client SDK project scope"
            value={scopeMode}
            onValueChange={(value) => onSelectScopeMode(value as SdkProjectScopeMode)}
            className="grid grid-cols-1 sm:grid-cols-2"
          >
            <RadioPrimitive.Root value="all" className={optionCardClassName(scopeMode === "all")}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">All projects</span>
                <span className="block text-xs text-muted-foreground">
                  Covers all {projectCountText} with an environment-wide key
                </span>
              </span>
            </RadioPrimitive.Root>
            <RadioPrimitive.Root
              value="selected"
              className={optionCardClassName(scopeMode === "selected")}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">Selected projects</span>
                <span className="block text-xs text-muted-foreground">
                  Limit this app to specific projects
                </span>
              </span>
            </RadioPrimitive.Root>
          </RadioGroup>

          {scopeMode === "selected" ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {projects.map((project) => {
                const checked = selectedSet.has(project.projectId);
                return (
                  <label
                    key={project.projectId}
                    className={cn(optionCardClassName(checked), "items-center")}
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => onToggleProject(project.projectId)}
                    />
                    <FolderIcon
                      aria-hidden
                      className={cn(
                        "size-4 shrink-0",
                        checked ? "text-primary" : "text-muted-foreground",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                      {project.title}
                    </span>
                  </label>
                );
              })}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function A2aProjectTargetSection({
  environment,
  environmentLabel,
  projects,
  selectedProjectId,
  accessResult,
  a2aCardsByProject,
  onSelectProject,
}: {
  readonly environment: EnvironmentPresentation;
  readonly environmentLabel: string;
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly selectedProjectId: ProjectId | null;
  readonly accessResult: AsyncResult.AsyncResult<FideClientListResult, unknown> | null;
  readonly a2aCardsByProject: ReadonlyMap<ProjectId, FideProjectA2ACard> | null;
  readonly onSelectProject: (projectId: ProjectId) => void;
}) {
  const accessText = useClientAccessText(environment);

  return (
    <section className="space-y-2.5">
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium text-foreground">Which project?</h3>
        <p className="text-xs text-muted-foreground">
          Each project gets its own <code className="font-mono">/a2a/&lt;project&gt;</code> endpoint
          and Agent Card.
        </p>
      </div>

      {environment.connection.phase !== "connected" ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          Connect to {environmentLabel} first to configure A2A.
        </p>
      ) : accessResult !== null && AsyncResult.isFailure(accessResult) ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          {accessText(accessResult.cause)}
        </p>
      ) : projects.length === 0 ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          No projects on {environmentLabel}. Add a project there to configure A2A.
        </p>
      ) : (
        <RadioGroup
          aria-label="Target project"
          value={selectedProjectId}
          onValueChange={(value) => onSelectProject(value as ProjectId)}
          className={cn("grid", projects.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1")}
        >
          {projects.map((project) => {
            const selected = project.projectId === selectedProjectId;
            const active = a2aCardsByProject?.get(project.projectId)?.enabled === true;
            return (
              <RadioPrimitive.Root
                key={project.projectId}
                value={project.projectId}
                className={cn(optionCardClassName(selected), "items-center")}
              >
                <FolderIcon
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0",
                    selected ? "text-primary" : "text-muted-foreground",
                  )}
                />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {project.title}
                </span>
                {a2aCardsByProject === null ? null : active ? (
                  <Badge size="sm" variant="outline">
                    A2A
                  </Badge>
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground/70">Off</span>
                )}
              </RadioPrimitive.Root>
            );
          })}
        </RadioGroup>
      )}
    </section>
  );
}

function MethodOptionCard({
  value,
  selected,
  icon: Icon,
  title,
  description,
}: {
  readonly value: UseInAnotherAppMethod;
  readonly selected: boolean;
  readonly icon: typeof PlugIcon;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <RadioPrimitive.Root
      value={value}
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
