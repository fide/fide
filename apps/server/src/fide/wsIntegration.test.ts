// oxlint-disable-next-line effecttsgo/node-builtin-import -- Binds the WebSocket upgrade fixture.
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as RelayClient from "@t3tools/shared/relayClient";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import {
  AuthEnvironmentScope,
  AuthSessionId,
  type ChatGptTransferredProfile,
  CommandId,
  EventId,
  MessageId,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadLaunchInput,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ProviderSetupError,
  RunId,
  ScheduledTaskError,
  ScheduledTaskId,
  ThreadId,
  VcsProcessSpawnError,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Socket from "effect/socket/Socket";
import * as SqlClient from "effect/sql/SqlClient";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as NpmRelease from "../cloud/npmRelease.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServerConfigModule from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ProcessDiagnostics from "../diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "../diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "../diagnostics/TraceDiagnostics.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "../environment/RemoteOpenTargets.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as FeedbackStore from "../feedback/FeedbackStore.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as HomeWidgets from "../homeWidgets.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as Keybindings from "../keybindings.ts";
import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as McpAppRequests from "../mcpApps/McpAppRequests.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as OtlpEndpointCheck from "../observability/OtlpEndpointCheck.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as NativeChildWorkQuery from "../orchestration-v2/NativeChildWorkQuery.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as PullRequestSyncReactor from "../orchestration-v2/PullRequestSyncReactor.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as PeerClientPairing from "../peer/PeerClientPairing.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerThreadRelay from "../peer/PeerThreadRelay.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as DatabaseStorage from "../persistence/DatabaseStorage.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as AcpRegistrySessions from "../provider/AcpRegistrySessions.ts";
import * as AntigravityInstallation from "../provider/AntigravityInstallation.ts";
import * as CodexInstallation from "../provider/CodexInstallation.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderInstallation from "../provider/providerInstallation.ts";
import * as ProviderMaintenanceRunner from "../provider/providerMaintenanceRunner.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";
import * as ReviewService from "../review/ReviewService.ts";
import * as SecretCheck from "../secrets/SecretCheck.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as SourceControlDiscovery from "../sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlSignIn from "../sourceControl/SourceControlSignIn.ts";
import * as StorageCleanup from "../storageCleanup.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as TriageService from "../triage/TriageService.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsProvisioningService from "../vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as Workflows from "../workflows/Workflows.ts";
// oxlint-disable-next-line t3code/no-layout-command-approval-writes -- An empty double: these tests never approve layout commands.
import * as LayoutCommandApprovalWrites from "../workspace/LayoutCommandApprovalWrites.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { CLOUD_LINKED_USER_ID } from "../cloud/config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as Ws from "../ws.ts";
import { ExternalTurnRegistry } from "./client/ExternalTurnRegistry.ts";
import { recordOwnerIdentity, type FideCaller } from "./linkIdentity.ts";
import * as FideDatabaseModule from "./persistence/FideDatabase.ts";
import { FideDatabase } from "./persistence/FideDatabase.ts";
import { createSandboxActivityTracker, SandboxActivity } from "./SandboxActivity.ts";
import { ThreadSuggestionStore } from "./suggestions/ThreadSuggestionStore.ts";
import { identity, T3ImportedSessions } from "./t3Import/sessionIdentity.ts";
import { FideTurnGate } from "./turnGate.ts";
import { layerFideWsTest } from "./wsTestLayers.ts";

/*
 * Each test drives Fide behavior that lives in `ws.ts` through its RPC layer, so it fails when
 * that integration is dropped. The modules themselves have their own unit tests.
 */

const WORKSPACE_LINK = "workspace_acme";
const OWNER = "workspace_acme:user_owner";
const INSTANCE = ProviderInstanceId.make("claudeAgent");
const THREAD = ThreadId.make("thread:fide-ws");
const PROJECT = ProjectId.make("project:fide-ws");
const RUN = RunId.make("run:fide-ws");
const SESSION_ID = AuthSessionId.make("fide-ws-session");
const ALL_SCOPES = [...AuthEnvironmentScope.literals];
const NOW = "2026-12-16T00:00:00.000Z";

const TESTED_TAGS = [
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  ORCHESTRATION_V2_WS_METHODS.launchThread,
  ORCHESTRATION_V2_WS_METHODS.subscribeThread,
  WS_METHODS.providerAuthStart,
  WS_METHODS.providerAuthRespond,
  WS_METHODS.providerAuthComplete,
  WS_METHODS.chatGptReconnectProfile,
  WS_METHODS.chatGptImportProfile,
  WS_METHODS.scheduledTasksUpsert,
  WS_METHODS.scheduledTasksSetEnabled,
  WS_METHODS.scheduledTasksRunNow,
  WS_METHODS.agentSessionsScan,
  WS_METHODS.agentSessionsImport,
  WS_METHODS.fideProvidersEligibility,
] as const;
const testedRpcs = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      (typeof TESTED_TAGS)[number]
    > => !(TESTED_TAGS as ReadonlyArray<string>).includes(tag),
  ),
);

/** A service double holding only the members a test reaches. */
const stub = <I, S>(service: Context.Key<I, S>, implementation: Partial<S>): Layer.Layer<I> =>
  Layer.succeed(service, implementation as S);

// Services `layerWsRpc` acquires that these tests never reach.
const layerUnusedServices = Layer.mergeAll(
  stub(BuiltInDrivers.SourceControlDrivers, { kinds: [], loaded: () => [] }),
  stub(DocumentText.DocumentText, {}),
  stub(SecretCheck.SecretCheck, {}),
  stub(WorkspacePaths.WorkspacePaths, {}),
  stub(TraceDiagnostics.TraceDiagnostics, {}),
  stub(TriageService.TriageService, {}),
  stub(TextGenerators.TextGenerators, {}),
  stub(ProjectFaviconResolver.ProjectFaviconResolver, {}),
  stub(ProjectEnrichment.ProjectEnrichmentService, {}),
  stub(AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator, {}),
  stub(AcpRegistrySupport.AcpRegistryCatalog, {}),
  stub(AcpRegistrySessions.AcpRegistrySessions, {}),
  stub(AntigravityInstallation.AntigravityInstallation, {
    managedDirectory: "/unused",
    supported: true,
  }),
  stub(BackgroundPolicy.BackgroundPolicy, {}),
  stub(CheckpointDiffQuery.CheckpointDiffQuery, {}),
  stub(CheckpointStore.CheckpointStore, {}),
  stub(NativeChildWorkQuery.NativeChildWorkQuery, {}),
  stub(CommandOutputHub.CommandOutputHub, {}),
  ThreadViewers.layer,
  stub(CodexInstallation.CodexInstallation, { managedDirectory: "/unused" }),
  stub(DeviceService.DeviceService, {}),
  stub(EnvironmentTheme.EnvironmentThemeService, {}),
  stub(GitWorkflowService.GitWorkflowService, {}),
  stub(HostResources.HostResources, {}),
  stub(McpAppRequests.McpAppRequests, {}),
  stub(McpSignIn.McpSignIn, {}),
  McpProviderSessions.layer,
  stub(AgentMcpServers.AgentMcpServers, {}),
  stub(ModelManifest.ModelManifest, {}),
  stub(Orchestrator.OrchestratorV2, {}),
  stub(OtlpEndpointCheck.OtlpEndpointCheck, {}),
  stub(PairingGrantStore.PairingGrantStore, {}),
  stub(PeerLinks.PeerLinks, {}),
  stub(PeerLinkRequests.PeerLinkRequests, {}),
  stub(PeerThreadRelay.PeerThreadRelay, {}),
  stub(PeerClientPairing.PeerClientPairing, {}),
  stub(ThreadHandoff.ThreadHandoff, {}),
  stub(PortScanner.PortDiscovery, { trackAgent: () => () => undefined }),
  stub(PreviewManager.PreviewManager, {}),
  stub(ProcessDiagnostics.ProcessDiagnostics, {}),
  stub(ProcessResourceMonitor.ProcessResourceMonitor, {}),
  stub(ProjectCloneTracker.ProjectCloneTracker, {}),
  stub(ProjectService.ProjectService, {}),
  stub(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {}),
  stub(ProjectStore.ProjectStoreV2, { listShells: () => Effect.die("unused") }),
  stub(ProviderInstallation.ProviderInstallation, {}),
  stub(ProviderLatestVersions.ProviderLatestVersions, {}),
  stub(ProviderMaintenanceRunner.ProviderMaintenanceRunner, {}),
  stub(ProviderSessionManager.ProviderSessionManagerV2, {}),
  stub(PullRequestReviewGuideService.PullRequestReviewGuideService, {}),
  stub(PullRequestService.PullRequestService, {}),
  stub(IssueService.IssueService, {}),
  stub(ThreadIssueService.ThreadIssueService, {}),
  stub(IssueTrackerConnections.IssueTrackerConnections, {}),
  stub(PullRequestSyncReactor.PullRequestSyncReactor, {}),
  stub(RelayClient.RelayClient, {}),
  stub(RepositoryIdentityResolver.RepositoryIdentityResolver, {}),
  stub(ResourceTelemetry.ResourceTelemetry, {}),
  stub(ReviewService.ReviewService, {}),
  Layer.succeed(Workflows.Workflows, Workflows.disabled),
  stub(HomeWidgets.HomeWidgetService, {}),
  stub(WorkflowRuntime.WorkflowDefinitions, {}),
  stub(SecretRequests.SecretRequests, {}),
  stub(FeedbackStore.FeedbackStore, {}),
  stub(SecretResolver.SecretResolver, {}),
  stub(GuestShareService.GuestShareService, {}),
  stub(ServerLifecycleEvents.ServerLifecycleEvents, {}),
  stub(ServerSelfUpdate.ServerSelfUpdate, {}),
  stub(NpmRelease.NpmRelease, {}),
  stub(SourceControlDiscovery.SourceControlDiscovery, {}),
  stub(SourceControlRepositoryService.SourceControlRepositoryService, {}),
  stub(SourceControlSignIn.SourceControlSignIn, {}),
  stub(StorageCleanup.StorageCleanup, {}),
  stub(DatabaseStorage.DatabaseStorage, {}),
  stub(TerminalManager.TerminalManager, {}),
  stub(ThreadSearch.ThreadSearch, {}),
  stub(UsageService.UsageService, {}),
  stub(VcsProvisioningService.VcsProvisioningService, {}),
  stub(VcsStatusBroadcaster.VcsStatusBroadcaster, {}),
  stub(WorkspaceEntries.WorkspaceEntries, {}),
  stub(WorkspaceFolders.WorkspaceFolders, {}),
  stub(TaskFolders.TaskFolders, {}),
  stub(ThreadWorktreeRestore, {}),
  stub(LayoutCommandApprovalWrites.LayoutCommandApprovalWrites, {}),
  stub(WorkspaceFileSystem.WorkspaceFileSystem, {}),
  stub(WorktreeSetupTracker.WorktreeSetupTracker, {}),
  stub(ExternalLauncher.ExternalLauncher, {}),
  stub(ProviderRegistry.ProviderRegistry, {}),
  stub(UsageLimitSources.UsageLimitSources, {}),
  stub(RemoteOpenTargets.RemoteOpenTargets, {}),
  stub(DirectEndpoints.DirectEndpoints, {}),
  stub(ManagedProjectFolders.ManagedProjectFolders, { namedProjectsRoot: "/unused" }),
  stub(ThreadWorkspaceService.ThreadWorkspaceService, {}),
  stub(ServerEnvironment.ServerEnvironment, {}),
  stub(PreviewAutomationBroker.PreviewAutomationBroker, {}),
  stub(ServerBrowser.ServerBrowser, { profileReporter: Effect.succeed(() => Effect.void) }),
  stub(VcsProcess.VcsProcess, {
    run: (input) =>
      Effect.fail(
        new VcsProcessSpawnError({
          operation: input.operation,
          command: input.command,
          cwd: input.cwd,
          cause: "The Fide WebSocket integration tests run no VCS commands",
        }),
      ),
  }),
  FeatureFlags.layerTest(),
);

/** Real settings, keybindings, config and an in-memory database. */
const layerConfigSources = Layer.mergeAll(
  Keybindings.layer,
  AssetSigner.layer.pipe(Layer.provide(ServerSecretStore.layer)),
  WorkspacePreviewRevisions.layer,
  ServerSettings.layer.pipe(
    Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
  ),
).pipe(
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(
      ServerConfigModule.layerTest(process.cwd(), { prefix: "t3-fide-ws-integration-test-" }),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

function memorySecrets(): ServerSecretStore.ServerSecretStore["Service"] {
  const values = new Map<string, Uint8Array>();
  return {
    get: (name) => Effect.sync(() => Option.fromNullishOr(values.get(name))),
    set: (name, value) => Effect.sync(() => void values.set(name, value)),
    create: (name, value) => Effect.sync(() => void values.set(name, value)),
    getOrCreateRandom: () => Effect.die("unused"),
    remove: (name) => Effect.sync(() => void values.delete(name)),
  };
}

/** Puts the server on a `Shared` workspace link whose owner is `OWNER`. */
const shareEnvironment = (secrets: ServerSecretStore.ServerSecretStore["Service"]) =>
  secrets
    .set(CLOUD_LINKED_USER_ID, new TextEncoder().encode(WORKSPACE_LINK))
    .pipe(
      Effect.andThen(
        recordOwnerIdentity(secrets, { linkUserId: WORKSPACE_LINK, ownerUserId: OWNER }),
      ),
    );

const projectionWithRuns = (runs: ReadonlyArray<{ readonly status: string }>) =>
  ({
    runs: runs.map((run) => ({ ...run, id: RUN, threadId: THREAD })),
    messages: [],
    checkpoints: [],
    contextHandoffs: [],
    subagents: [],
    turnItems: [],
    visibleTurnItems: [],
  }) as unknown as OrchestrationV2ThreadProjection;

const layerTest = Layer.mergeAll(
  Layer.fresh(layerConfigSources),
  Layer.fresh(FideDatabaseModule.layerMemory),
  stub(PreviewAutomationBroker.PreviewAutomationBroker, {}),
  stub(ServerBrowser.ServerBrowser, {}),
);

/** What the doubles saw; every list starts empty. */
function makeRecorder() {
  return {
    secrets: memorySecrets(),
    dispatched: [] as Array<OrchestrationV2Command>,
    launched: [] as Array<ThreadLaunchService.ThreadLaunchInput>,
    launchGate: [] as Array<"allowed" | "denied">,
    scheduleGate: [] as Array<"allowed" | "denied">,
    providerAuth: [] as Array<string>,
    clearedSuggestions: [] as Array<ThreadId>,
    trackedRuns: [] as Array<{
      readonly credentialId: string;
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }>,
    scannedKeys: [] as Array<ReadonlyArray<string>>,
    importedKeys: [] as Array<ReadonlyArray<string>>,
    snapshotLoads: 0,
    liveEvents: Stream.empty as Stream.Stream<OrchestrationV2StoredEvent>,
  };
}
type Recorder = ReturnType<typeof makeRecorder>;

const gateOutcome = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit) ? ("allowed" as const) : ("denied" as const);

const reachedProviderAuth = (
  recorder: Recorder,
  operation: string,
  instanceId: ProviderInstanceId,
) =>
  Effect.sync(() => {
    recorder.providerAuth.push(operation);
  }).pipe(
    Effect.andThen(
      Effect.fail(
        new ProviderSetupError({ instanceId, operation, detail: "reached the provider" }),
      ),
    ),
  );

const reachedSchedule = (recorder: Recorder) =>
  Effect.gen(function* () {
    const gate = yield* FideTurnGate;
    const exit = yield* gate.checkTarget({ instanceId: INSTANCE }).pipe(Effect.exit);
    recorder.scheduleGate.push(gateOutcome(exit));
    return yield* new ScheduledTaskError({
      message: Exit.isFailure(exit) ? "gate denied" : "reached the schedule",
    });
  });

/** Doubles that record what `ws.ts` hands them, over the unused service set. */
const recordingServices = (recorder: Recorder) =>
  Layer.mergeAll(
    layerUnusedServices,
    layerFideWsTest,
    Layer.succeed(ServerSecretStore.ServerSecretStore, recorder.secrets),
    stub(EnvironmentAuth.EnvironmentAuth, {}),
    stub(SessionStore.SessionStore, { cookieName: "fide-ws-test", legacyCookieName: undefined }),
    stub(AnalyticsService.AnalyticsService, {
      record: () => Effect.succeed(true),
      recordOwners: () => Effect.void,
    }),
    stub(ServerRuntimeStartup.ServerRuntimeStartup, { enqueueCommand: (effect) => effect }),
    // Unknown instances read as unknown credentials, which the guard refuses to non-owners.
    stub(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: () => Effect.undefined,
      listInstances: Effect.succeed([]),
    }),
    stub(ThreadManagement.ThreadManagementService, {
      dispatch: (command) =>
        Effect.sync(() => {
          recorder.dispatched.push(command as OrchestrationV2Command);
          const storedEvents =
            command.type === "message.dispatch"
              ? [
                  {
                    sequence: 1,
                    event: { type: "run.created", payload: { id: RUN, threadId: THREAD } },
                  },
                ]
              : [];
          return { sequence: 1, storedEvents } as unknown as Effect.Success<
            ReturnType<ThreadManagement.ThreadManagementService["Service"]["dispatch"]>
          >;
        }),
      getThreadRecords: (() =>
        Effect.succeed({
          thread: { projectId: PROJECT, modelSelection: { instanceId: INSTANCE, model: "m" } },
          providerSessions: [],
        })) as unknown as ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"],
      ensureLegacyTranscript: () => Effect.void,
      getThreadShell: () => Effect.succeed(null),
      getThreadSnapshot: () =>
        Effect.sync(() => {
          recorder.snapshotLoads += 1;
          return {
            schemaVersion: 1,
            snapshotSequence: 100 * recorder.snapshotLoads,
            projection: projectionWithRuns([]),
          };
        }),
      streamStoredEventsFrom: () => recorder.liveEvents,
    }),
    stub(ThreadLaunchService.ThreadLaunchService, {
      resolveClientWorkspaceStrategy: (input) =>
        Effect.succeed(
          input.workspaceStrategy as ThreadLaunchService.ThreadLaunchWorkspaceStrategy,
        ),
      checkWorktreeBase: () => Effect.void,
      launch: (input) =>
        Effect.gen(function* () {
          recorder.launched.push(input);
          const gate = yield* FideTurnGate;
          const exit = yield* gate.checkTarget({ instanceId: INSTANCE }).pipe(Effect.exit);
          recorder.launchGate.push(gateOutcome(exit));
          return {
            threadId: THREAD,
            resumed: false,
            projection: projectionWithRuns([{ status: "queued" }]),
          };
        }),
    }),
    stub(ProviderAuthService.ProviderAuthService, {
      start: (input) => reachedProviderAuth(recorder, "start", input.instanceId),
      respond: (input) => reachedProviderAuth(recorder, "respond", input.instanceId),
      complete: (input) => reachedProviderAuth(recorder, "complete", input.instanceId),
      reconnectProfile: (input) =>
        reachedProviderAuth(recorder, "reconnectProfile", input.instanceId),
      importProfile: (input) => reachedProviderAuth(recorder, "importProfile", input.instanceId),
    }),
    stub(ScheduledTasks.ScheduledTaskService, {
      upsert: () => reachedSchedule(recorder),
      setEnabled: () => reachedSchedule(recorder),
      runNow: () => reachedSchedule(recorder),
    }),
    stub(ThreadSuggestionStore, {
      clearThread: (threadId) =>
        Effect.sync(() => {
          recorder.clearedSuggestions.push(threadId);
        }),
    }),
    stub(ExternalTurnRegistry, {
      trackRunUntilEnded: (run) =>
        Effect.sync(() => {
          recorder.trackedRuns.push(run);
        }),
    }),
    stub(AgentSessionScanner.AgentSessionScanner, {
      scan: Effect.gen(function* () {
        recorder.scannedKeys.push([...(yield* T3ImportedSessions)]);
        return { candidates: [], scannedAt: NOW };
      }),
    }),
    stub(AgentSessionImporter.AgentSessionImporter, {
      importRecentAgentThreads: (_input, keys) =>
        Effect.sync(() => {
          recorder.importedKeys.push([...(keys ?? [])]);
          return { importedCount: 0, skippedCount: 0 };
        }),
    }),
  );

const session = {
  sessionId: SESSION_ID,
  subject: "fide-ws-test",
  method: "browser-session-cookie",
  scopes: ALL_SCOPES,
} satisfies EnvironmentAuth.AuthenticatedSession;

/** A client of `layerWsRpc`; without `caller` it uses `layerWsRpc`'s default caller. */
const makeClient = Effect.fn("test.fideWsClient")(function* (
  recorder: Recorder,
  caller?: FideCaller,
) {
  const fide = yield* FideDatabase;
  const sql = yield* SqlClient.SqlClient;
  const services = Layer.mergeAll(
    recordingServices(recorder),
    Layer.succeed(FideDatabase, fide),
    Layer.succeed(SqlClient.SqlClient, sql),
    OrchestrationEventStore.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql))),
  );
  return yield* RpcTest.makeClient(testedRpcs).pipe(
    Effect.provide(
      Ws.layerWsRpc(
        session,
        {},
        yield* ServerBrowser.ServerBrowser,
        () => Effect.void,
        { secretReferences: true },
        undefined,
        ...(caller === undefined ? [] : [caller]),
      ).pipe(Layer.provide(services), Layer.merge(RpcAuthorization.layer(ALL_SCOPES))),
    ),
  );
});
type Client = Effect.Success<ReturnType<typeof makeClient>>;
type Call = (client: Client) => Effect.Effect<unknown, { readonly _tag: string }>;

const loopbackCaller: FideCaller = { session, isLoopback: true };
const remoteCaller: FideCaller = { session, isLoopback: false };

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
const messageDispatch = (context?: MessageDispatch["context"]): MessageDispatch => ({
  type: "message.dispatch",
  createdBy: "user",
  creationSource: "web",
  commandId: CommandId.make("command:message"),
  threadId: THREAD,
  messageId: MessageId.make("message:fide-ws"),
  text: "Hello",
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  ...(context === undefined ? {} : { context }),
});

const spoofedContext = {
  version: 1 as const,
  records: [],
  fideSender: { userId: "workspace_acme:user_mallory", name: "Mallory" },
} as MessageDispatch["context"];

const launchInput = (
  initialMessage?: OrchestrationV2ThreadLaunchInput["initialMessage"],
): OrchestrationV2ThreadLaunchInput => ({
  commandId: CommandId.make("command:launch"),
  threadId: THREAD,
  projectId: PROJECT,
  title: "Fide launch" as OrchestrationV2ThreadLaunchInput["title"],
  modelSelection: { instanceId: INSTANCE, model: "m" },
  runtimeMode: "full-access",
  interactionMode: "default",
  workspaceStrategy: { type: "root" },
  ...(initialMessage === undefined ? {} : { initialMessage }),
});

const trackedRun = {
  credentialId: `ws-session:${SESSION_ID}`,
  projectId: PROJECT,
  threadId: THREAD,
  runId: RUN,
};

describe("Fide integration in ws.ts", () => {
  it.effect("the default caller is not loopback, so a Shared link restricts it", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* shareEnvironment(recorder.secrets);
      const defaultClient = yield* makeClient(recorder);
      const local = yield* makeClient(recorder, loopbackCaller);

      assert.isTrue((yield* defaultClient[WS_METHODS.fideProvidersEligibility]({})).restricted);
      assert.isFalse((yield* local[WS_METHODS.fideProvidersEligibility]({})).restricted);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("dispatch refuses a turn the provider guard denies and sends it otherwise", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* shareEnvironment(recorder.secrets);
      const remote = yield* makeClient(recorder, remoteCaller);

      const refused = yield* remote[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
        messageDispatch(),
      ).pipe(Effect.flip);
      assert.strictEqual(refused._tag, "OrchestrationV2DispatchCommandError");
      assert.deepEqual(recorder.dispatched, []);

      const owner = yield* makeClient(recorder, loopbackCaller);
      yield* owner[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](messageDispatch());
      assert.lengthOf(recorder.dispatched, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("dispatch stamps the verified sender over a client-supplied one", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* shareEnvironment(recorder.secrets);
      const owner = yield* makeClient(recorder, loopbackCaller);

      yield* owner[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](messageDispatch(spoofedContext));
      const [sent] = recorder.dispatched;
      assert.deepEqual(sent?.type === "message.dispatch" ? sent.context?.fideSender : undefined, {
        userId: OWNER,
        name: "Mallory",
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("dispatch records the runs it creates against the connection's session", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      const client = yield* makeClient(recorder, loopbackCaller);

      yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](messageDispatch());
      assert.deepEqual(recorder.trackedRuns, [trackedRun]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("deleting a thread clears its suggestions", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      const client = yield* makeClient(recorder, loopbackCaller);

      yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](messageDispatch());
      assert.deepEqual(recorder.clearedSuggestions, []);
      yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.delete",
        commandId: CommandId.make("command:delete"),
        threadId: THREAD,
      });
      assert.deepEqual(recorder.clearedSuggestions, [THREAD]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("launch refuses a first turn the provider guard denies before launching", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* shareEnvironment(recorder.secrets);
      const remote = yield* makeClient(recorder, remoteCaller);

      const refused = yield* remote[ORCHESTRATION_V2_WS_METHODS.launchThread](
        launchInput({ text: "Hello", attachments: [] }),
      ).pipe(Effect.flip);
      assert.strictEqual(refused._tag, "OrchestrationV2ThreadLaunchError");
      assert.deepEqual(recorder.launched, []);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("launch gives the thread service the caller's turn gate", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* shareEnvironment(recorder.secrets);
      const remote = yield* makeClient(recorder, remoteCaller);

      // Without a first message the launch reaches the service, which checks the gate itself.
      yield* remote[ORCHESTRATION_V2_WS_METHODS.launchThread](launchInput());
      assert.deepEqual(recorder.launchGate, ["denied"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("launch stamps the verified sender and records the runs it creates", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* shareEnvironment(recorder.secrets);
      const owner = yield* makeClient(recorder, loopbackCaller);

      yield* owner[ORCHESTRATION_V2_WS_METHODS.launchThread](
        launchInput({ text: "Hello", attachments: [], context: spoofedContext }),
      );
      assert.deepEqual(recorder.launched[0]?.initialMessage?.context?.fideSender, {
        userId: OWNER,
        name: "Mallory",
      });
      assert.deepEqual(recorder.trackedRuns, [trackedRun]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  const profile: ChatGptTransferredProfile = {
    registration: { clientId: "oaiapp_fide" },
    credentials: {
      clientId: "oaiapp_fide",
      accessToken: "access",
      refreshToken: null,
      idToken: "id",
      issuer: "https://auth.example",
      expiresAt: 0,
      earliestRefreshAt: null,
      scopes: [],
      subject: "subject",
      email: null,
    },
  };
  const flowId = "flow-1" as Parameters<
    ProviderAuthService.ProviderAuthService["Service"]["respond"]
  >[0]["flowId"];
  const providerSignIn: ReadonlyArray<{ readonly rpc: string; readonly call: Call }> = [
    {
      rpc: WS_METHODS.providerAuthStart,
      call: (client) => client[WS_METHODS.providerAuthStart]({ instanceId: INSTANCE }),
    },
    {
      rpc: WS_METHODS.providerAuthRespond,
      call: (client) =>
        client[WS_METHODS.providerAuthRespond]({
          instanceId: INSTANCE,
          flowId,
          interactionId: flowId,
          response: { type: "browser", action: "accept" },
        }),
    },
    {
      rpc: WS_METHODS.providerAuthComplete,
      call: (client) =>
        client[WS_METHODS.providerAuthComplete]({
          instanceId: INSTANCE,
          flowId,
          callbackUrl: "https://callback.example/?code=1",
        } as Parameters<Client[typeof WS_METHODS.providerAuthComplete]>[0]),
    },
    {
      rpc: WS_METHODS.chatGptReconnectProfile,
      call: (client) =>
        client[WS_METHODS.chatGptReconnectProfile]({ instanceId: INSTANCE, methodId: "chatgpt" }),
    },
    {
      rpc: WS_METHODS.chatGptImportProfile,
      call: (client) => client[WS_METHODS.chatGptImportProfile]({ instanceId: INSTANCE, profile }),
    },
  ];
  it.effect.each(providerSignIn)(
    "$rpc refuses provider sign-in to a caller the guard restricts",
    ({ call }) =>
      Effect.gen(function* () {
        const recorder = makeRecorder();
        yield* shareEnvironment(recorder.secrets);
        const remote = yield* makeClient(recorder, remoteCaller);

        const refused = yield* call(remote).pipe(Effect.asVoid, Effect.flip);
        assert.strictEqual(refused._tag, "ProviderSetupError");
        assert.deepEqual(recorder.providerAuth, []);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  const scheduledTaskId = ScheduledTaskId.make("schedule-1");
  const scheduleChanges: ReadonlyArray<{ readonly rpc: string; readonly call: Call }> = [
    {
      rpc: WS_METHODS.scheduledTasksUpsert,
      call: (client) =>
        client[WS_METHODS.scheduledTasksUpsert]({
          title: "Nightly",
          prompt: "Summarize the day",
          enabled: true,
          schedule: { type: "interval", everyMs: 60_000 },
          projectId: PROJECT,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: INSTANCE, model: "m" },
          runtimeMode: "full-access",
          interactionMode: "default",
        } as Parameters<Client[typeof WS_METHODS.scheduledTasksUpsert]>[0]),
    },
    {
      rpc: WS_METHODS.scheduledTasksSetEnabled,
      call: (client) =>
        client[WS_METHODS.scheduledTasksSetEnabled]({ id: scheduledTaskId, enabled: true }),
    },
    {
      rpc: WS_METHODS.scheduledTasksRunNow,
      call: (client) => client[WS_METHODS.scheduledTasksRunNow]({ id: scheduledTaskId }),
    },
  ];
  it.effect.each(scheduleChanges)(
    "$rpc gives the schedule service the caller's turn gate",
    ({ call }) =>
      Effect.gen(function* () {
        const recorder = makeRecorder();
        yield* shareEnvironment(recorder.secrets);
        const remote = yield* makeClient(recorder, remoteCaller);

        const refused = yield* call(remote).pipe(Effect.asVoid, Effect.flip);
        assert.strictEqual(refused._tag, "ScheduledTaskError");
        assert.deepEqual(recorder.scheduleGate, ["denied"]);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("agent session scan and import see the sessions T3 import already copied", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      const fide = yield* FideDatabase;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES (${THREAD}, ${PROJECT}, 'Imported', 'codex', 'full-access', 'default',
          ${NOW}, ${NOW}, '{}')`;
      yield* fide.sql`INSERT INTO t3_import_sessions (driver, instance_id, native_id, thread_id)
        VALUES ('codex', 'codex', 'native-1', ${THREAD})`;
      const client = yield* makeClient(recorder, loopbackCaller);

      const copied = [identity("codex", "codex", "native-1")];
      yield* client[WS_METHODS.agentSessionsScan]({});
      yield* client[WS_METHODS.agentSessionsImport]({ projectId: PROJECT });
      assert.deepEqual(recorder.scannedKeys, [copied]);
      assert.deepEqual(recorder.importedKeys, [copied]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  const clearedEvent = (sequence: number) =>
    ({
      sequence,
      event: {
        id: EventId.make(`cleared:${sequence}`),
        type: "thread.imported-history-cleared",
        threadId: THREAD,
        occurredAt: DateTime.makeUnsafe(NOW),
        payload: {},
      },
    }) as OrchestrationV2StoredEvent;

  it.effect("a live thread stream replaces an imported-history reset with a fresh snapshot", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      recorder.liveEvents = Stream.make(clearedEvent(150));
      const client = yield* makeClient(recorder, loopbackCaller);

      const items = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
        threadId: THREAD,
      }).pipe(Stream.take(2), Stream.runCollect);
      assert.deepEqual(
        Array.from(items, (item) =>
          item.kind === "snapshot" ? `snapshot:${item.snapshotSequence}` : item.kind,
        ),
        ["snapshot:100", "snapshot:200"],
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("a resumed thread stream answers an imported-history reset with a snapshot", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      const sql = yield* SqlClient.SqlClient;
      const insert = (version: number, type: string, payload: object) => sql<{
        sequence: number;
      }>`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          ${`fide-ws:${version}`}, 'thread', ${THREAD}, ${version}, ${type},
          ${NOW}, 'server', ${JSON.stringify(payload)}, '{}', 2
        ) RETURNING sequence
      `;
      const [before] = yield* insert(0, "provider-session.detached", {
        providerSessionId: "session:fide-ws",
        detachedAt: NOW,
      });
      yield* insert(1, "thread.imported-history-cleared", {});
      const client = yield* makeClient(recorder, loopbackCaller);

      const first = yield* client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
        threadId: THREAD,
        afterSequence: before!.sequence,
      }).pipe(Stream.runHead);
      assert.strictEqual(Option.getOrUndefined(first)?.kind, "snapshot");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("Fide integration at the WebSocket upgrade", () => {
  it.live("a direct loopback socket is the owner and a forwarded one is not", () =>
    Effect.gen(function* () {
      const recorder = makeRecorder();
      yield* shareEnvironment(recorder.secrets);
      const recordedRpcs: Array<string> = [];
      const services = Layer.mergeAll(
        recordingServices(recorder),
        stub(EnvironmentAuth.EnvironmentAuth, {
          authenticateWebSocketUpgrade: () => Effect.succeed(session),
        }),
        stub(SessionStore.SessionStore, {
          cookieName: "fide-ws-test",
          legacyCookieName: undefined,
          markConnected: () => Effect.void,
          markDisconnected: () => Effect.void,
          awaitInvalidation: () => Effect.never,
        }),
        Layer.succeed(SandboxActivity, {
          ...createSandboxActivityTracker(),
          recordRpc: (method) => {
            recordedRpcs.push(method);
          },
        }),
        stub(OrchestrationEventStore.OrchestrationEventStore, {}),
        ProviderInstallationGate.layer,
        FetchHttpClient.layer,
      );
      const context = yield* Layer.build(
        HttpRouter.serve(Ws.layer, { disableListenLog: true }).pipe(
          Layer.provideMerge(
            NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
          ),
          Layer.provide(services),
          Layer.provide(layerConfigSources),
        ),
      );
      const server = Context.get(context, HttpServer.HttpServer);
      const url = `${HttpServer.formatAddress(server.address).replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}`;
      const restricted = (headers: Record<string, string>) =>
        Effect.gen(function* () {
          const client = yield* RpcClient.make(testedRpcs);
          return (yield* client[WS_METHODS.fideProvidersEligibility]({})).restricted;
        }).pipe(
          Effect.provide(
            RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
              Layer.provide(
                Layer.merge(
                  Socket.layerWebSocket(url, { headers }).pipe(
                    Layer.provide(NodeWS.layerWebSocketConstructor),
                  ),
                  RpcSerialization.layerJson,
                ),
              ),
            ),
          ),
          Effect.scoped,
        );

      assert.isFalse(yield* restricted({}));
      // A proxy or tunnel on this machine also arrives from loopback; it names the real client.
      assert.isTrue(yield* restricted({ "x-forwarded-for": "127.0.0.1" }));
      assert.isTrue(yield* restricted({ forwarded: "for=127.0.0.1" }));
      assert.include(recordedRpcs, WS_METHODS.fideProvidersEligibility);
    }).pipe(Effect.scoped),
  );
});
