import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { useAtomValue } from "@effect/atom-react";
import {
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type FideClientListResult,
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
import { DialogPopup } from "~/components/ui/dialog";
import { RadioGroup } from "~/components/ui/radio-group";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Skeleton } from "~/components/ui/skeleton";
import { WizardFooter, WizardHeader, WizardSteps } from "~/components/ui/wizard";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";

import {
  FideClientConfigureStep,
  FideClientConnectStep,
  useClientAccessText,
} from "./FideClientSettings";
import { clientAccessList } from "./clientCommands";
import {
  resolveSelectedEnvironmentId,
  resolveSelectedProjectId,
  selectClientProjects,
  type ClientProjectTarget,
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

  const selectEnvironment = (environmentId: EnvironmentId) => {
    setPickedEnvironmentId(environmentId);
    setPickedProjectId(null);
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

  const handleAdvanceFromTarget = () => {
    if (selectedEnvironment === null || effectiveMethod === null) return;
    if (effectiveMethod === "mcp") {
      setStage("mcp");
      return;
    }
    if (selectedProject !== null) {
      setStage("configure");
    }
  };

  const clientTitle =
    selectedProject !== null && selectedEnvironmentLabel !== null
      ? `${effectiveMethod === "a2a" ? "Connect via A2A" : "Connect with Client SDK"} · ${selectedProject.title}`
      : "Use Fide in another app";

  const clientStepIndex = stage === "connect" ? 2 : 1;
  const clientStepSummaries = [
    selectedEnvironmentLabel && selectedProject
      ? `${selectedEnvironmentLabel} · ${selectedProject.title}`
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
          selectedProject !== null &&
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
                key={`${selectedEnvironment.environmentId}:${selectedProject.projectId}:${effectiveMethod}`}
                environment={selectedEnvironment}
                environmentLabel={selectedEnvironmentLabel}
                target={selectedProject}
                surface={effectiveMethod}
                onBack={() => setStage("target")}
                onCancel={onClose}
                onContinue={() => setStage("connect")}
              />
            ) : (
              <FideClientConnectStep
                key={`${selectedEnvironment.environmentId}:${selectedProject.projectId}:${effectiveMethod}`}
                environment={selectedEnvironment}
                target={selectedProject}
                surface={effectiveMethod}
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
            stepLabels={targetStepLabels}
            onSelectEnvironment={selectEnvironment}
            onSelectMethod={setMethod}
            onSelectProject={setPickedProjectId}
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
            accessResult={null}
            stepLabels={targetStepLabels}
            onSelectEnvironment={selectEnvironment}
            onSelectMethod={setMethod}
            onSelectProject={setPickedProjectId}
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
  readonly stepLabels: readonly string[];
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onSelectMethod: (method: UseInAnotherAppMethod) => void;
  readonly onSelectProject: (projectId: ProjectId) => void;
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
  accessResult,
  stepLabels,
  onSelectEnvironment,
  onSelectMethod,
  onSelectProject,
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
  readonly accessResult: AsyncResult.AsyncResult<FideClientListResult, unknown> | null;
  readonly stepLabels: readonly string[];
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onSelectMethod: (method: UseInAnotherAppMethod) => void;
  readonly onSelectProject: (projectId: ProjectId) => void;
  readonly onCancel: () => void;
  readonly onNext: () => void;
}) {
  const messages = useMessages();
  const isProjectMethod = method === "a2a" || method === "sdk";
  const clientApiFailed = accessResult !== null && AsyncResult.isFailure(accessResult);
  const entriesByProject =
    accessResult !== null && AsyncResult.isSuccess(accessResult)
      ? new Map(accessResult.value.projects.map((entry) => [entry.projectId, entry]))
      : null;

  const canAdvance =
    selectedEnvironment !== null &&
    method !== null &&
    (method === "mcp" ||
      (selectedEnvironment.connection.phase === "connected" &&
        !clientApiFailed &&
        selectedProjectId !== null));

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
          <div className="space-y-6 px-6 py-5">
            <section className="space-y-2.5">
              <div className="space-y-0.5">
                <h3 className="text-sm font-medium text-foreground">
                  Which environment do you want to connect to?
                </h3>
                <p className="text-xs text-muted-foreground">
                  Choose the environment hosting your agents and projects.
                </p>
              </div>
              {candidates.length === 0 ? (
                <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
                  Connect to an environment first.
                </p>
              ) : (
                <RadioGroup
                  aria-label="Target environment"
                  value={selectedEnvironment?.environmentId ?? null}
                  onValueChange={(value) => onSelectEnvironment(value as EnvironmentId)}
                  className={cn(
                    "grid",
                    candidates.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1",
                  )}
                >
                  {candidates.map((environment) => {
                    const selected =
                      selectedEnvironment?.environmentId === environment.environmentId;
                    const label = settingsScopeEnvironmentLabel(environment, candidates);
                    const machineKind = resolveEnvironmentMachineKind(environment.serverConfig);
                    const count = projectCountByEnv.get(environment.environmentId) ?? 0;
                    const projectLabel =
                      count === 0 ? "No projects" : count === 1 ? "1 project" : `${count} projects`;
                    const statusLabel =
                      environment.connection.phase === "connected"
                        ? projectLabel
                        : connectionStatusTitle(environment.connection, messages);
                    return (
                      <RadioPrimitive.Root
                        key={environment.environmentId}
                        value={environment.environmentId}
                        className={optionCardClassName(selected)}
                      >
                        {machineKind ? (
                          <EnvironmentMachineIcon
                            aria-hidden
                            kind={machineKind}
                            className={cn(
                              "mt-0.5 size-4 shrink-0",
                              selected ? "text-primary" : "text-muted-foreground",
                            )}
                          />
                        ) : (
                          <MonitorIcon
                            aria-hidden
                            className={cn(
                              "mt-0.5 size-4 shrink-0",
                              selected ? "text-primary" : "text-muted-foreground",
                            )}
                          />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">
                            {label}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {statusLabel}
                          </span>
                        </span>
                      </RadioPrimitive.Root>
                    );
                  })}
                </RadioGroup>
              )}
            </section>

            <section className="space-y-2.5">
              <div className="space-y-0.5">
                <h3 className="text-sm font-medium text-foreground">How do you want to connect?</h3>
                <p className="text-xs text-muted-foreground">
                  {selectedEnvironment === null ||
                  selectedEnvironment.serverConfig?.environment.capabilities.fideServer === true
                    ? "MCP connects an AI app to all or selected projects; A2A and Client SDK connect to one project."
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
                      value="a2a"
                      selected={method === "a2a"}
                      icon={BotIcon}
                      title="A2A"
                      description="A2A v1.0 JSON-RPC endpoint & Agent Card"
                    />
                    <MethodOptionCard
                      value="sdk"
                      selected={method === "sdk"}
                      icon={Code2Icon}
                      title="Client SDK"
                      description="@fide-work/client HTTP & SSE API"
                    />
                  </>
                ) : null}
              </RadioGroup>
            </section>

            {isProjectMethod && selectedEnvironment !== null ? (
              <ProjectTargetSection
                environment={selectedEnvironment}
                environmentLabel={selectedEnvironmentLabel ?? selectedEnvironment.label}
                method={method}
                projects={projects}
                selectedProjectId={selectedProjectId}
                accessResult={accessResult}
                entriesByProject={entriesByProject}
                onSelectProject={onSelectProject}
              />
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

function ProjectTargetSection({
  environment,
  environmentLabel,
  method,
  projects,
  selectedProjectId,
  accessResult,
  entriesByProject,
  onSelectProject,
}: {
  readonly environment: EnvironmentPresentation;
  readonly environmentLabel: string;
  readonly method: "a2a" | "sdk";
  readonly projects: ReadonlyArray<ClientProjectTarget>;
  readonly selectedProjectId: ProjectId | null;
  readonly accessResult: AsyncResult.AsyncResult<FideClientListResult, unknown> | null;
  readonly entriesByProject: ReadonlyMap<
    ProjectId,
    FideClientListResult["projects"][number]
  > | null;
  readonly onSelectProject: (projectId: ProjectId) => void;
}) {
  const accessText = useClientAccessText(environment);
  const methodLabel = method === "a2a" ? "A2A" : "the Client SDK";

  return (
    <section className="space-y-2.5">
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium text-foreground">Which project?</h3>
        <p className="text-xs text-muted-foreground">
          {method === "a2a"
            ? "Each project gets its own A2A endpoint, Agent Card, and Environment API keys."
            : "Each project gets its own Client API endpoint, CORS origins, and Environment API keys."}
        </p>
      </div>

      {environment.connection.phase !== "connected" ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          Connect to {environmentLabel} first to configure {methodLabel}.
        </p>
      ) : accessResult !== null && AsyncResult.isFailure(accessResult) ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          {accessText(accessResult.cause)}
        </p>
      ) : projects.length === 0 ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 px-3.5 py-3 text-xs text-muted-foreground">
          No projects on {environmentLabel}. Add a project there to configure {methodLabel}.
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
            const entry = entriesByProject?.get(project.projectId);
            const active =
              method === "a2a"
                ? entry?.enabled === true && entry.a2a !== undefined
                : entry?.enabled === true;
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
                {entriesByProject === null ? null : active ? (
                  <Badge size="sm" variant="outline">
                    {method === "a2a" ? "A2A" : "SDK"}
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
