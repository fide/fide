import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ORCHESTRATION_V2_WS_METHODS, WS_METHODS } from "@t3tools/contracts";

import type { ServiceActivity } from "./contracts.ts";

/**
 * User-initiated RPCs that count as sandbox activity for idle auto-pause.
 * Passive subscriptions, reads, list/get/search queries, probes, and periodic
 * client refreshes are intentionally excluded so an untouched browser tab
 * does not keep a sandbox awake.
 */
export const USER_ACTION_RPC_METHODS: ReadonlySet<string> = new Set([
  // Orchestration and agent interaction
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  ORCHESTRATION_V2_WS_METHODS.launchThread,
  ORCHESTRATION_V2_WS_METHODS.forceStopThread,
  ORCHESTRATION_V2_WS_METHODS.stopWorkflow,
  WS_METHODS.workflowsAnswer,
  WS_METHODS.workflowsResume,
  WS_METHODS.workflowsCancel,
  WS_METHODS.workflowsSaveDefinition,
  WS_METHODS.workflowsDeleteDefinition,
  WS_METHODS.secretsAnswerRequest,
  WS_METHODS.agentFeedbackAnswerRequest,

  // Terminal input and lifecycle (not passive attach/observe streams)
  WS_METHODS.terminalOpen,
  WS_METHODS.terminalWrite,
  WS_METHODS.terminalResize,
  WS_METHODS.terminalClear,
  WS_METHODS.terminalClose,

  // File, project, and workspace edits
  WS_METHODS.projectsWriteFile,
  WS_METHODS.projectsMutate,
  WS_METHODS.projectsEnsureScratch,
  WS_METHODS.projectsCreateNew,
  WS_METHODS.projectsCreateFromThread,
  WS_METHODS.threadsMoveWorkspace,
  WS_METHODS.workspaceAddTaskFolderRepository,
  WS_METHODS.workspaceApproveLayoutCommands,
  WS_METHODS.assetsPersistChatAttachments,
  WS_METHODS.attachmentsCreateUploadUrl,
  WS_METHODS.attachmentsDelete,

  // VCS, git, PR, and issue writes
  WS_METHODS.vcsPull,
  WS_METHODS.vcsCreateWorktree,
  WS_METHODS.vcsRemoveWorktree,
  WS_METHODS.vcsCreateRef,
  WS_METHODS.vcsSwitchRef,
  WS_METHODS.vcsInit,
  WS_METHODS.gitRunStackedAction,
  WS_METHODS.gitPreparePullRequestThread,
  WS_METHODS.pullRequestsRunAction,
  WS_METHODS.pullRequestsUpdate,
  WS_METHODS.pullRequestsComment,
  WS_METHODS.pullRequestsUpdateComment,
  WS_METHODS.pullRequestsSubmitReview,
  WS_METHODS.pullRequestsReplyToThread,
  WS_METHODS.pullRequestsSetThreadResolution,
  WS_METHODS.pullRequestsSetReaction,
  WS_METHODS.pullRequestsRequestReviewers,
  WS_METHODS.pullRequestsSetLabels,
  WS_METHODS.pullRequestsSetFilesViewed,
  WS_METHODS.pullRequestsGenerateReviewGuide,
  WS_METHODS.issuesCreate,
  WS_METHODS.issuesComment,
  WS_METHODS.issuesUpdate,
  WS_METHODS.issuesSetState,
  WS_METHODS.issuesReact,
  WS_METHODS.projectCloneStart,
  WS_METHODS.projectCloneCancel,
  WS_METHODS.projectCloneRetry,
  WS_METHODS.sourceControlCloneRepository,
  WS_METHODS.sourceControlPublishRepository,

  // Preview, device, settings, provider, and tool actions
  WS_METHODS.previewOpen,
  WS_METHODS.previewResize,
  WS_METHODS.previewAdjust,
  WS_METHODS.previewClose,
  WS_METHODS.previewStopLocalServer,
  WS_METHODS.deviceOpen,
  WS_METHODS.deviceClose,
  WS_METHODS.deviceShutdown,
  WS_METHODS.deviceAction,
  WS_METHODS.serverUpdateSettings,
  WS_METHODS.serverUpdateProvider,
  WS_METHODS.serverUpsertKeybinding,
  WS_METHODS.serverRemoveKeybinding,
  WS_METHODS.providerAuthStart,
  WS_METHODS.providerAuthComplete,
  WS_METHODS.providerAuthRespond,
  WS_METHODS.providerAuthLogout,
  WS_METHODS.providerInstallStart,
  WS_METHODS.providerInstallRemove,
  WS_METHODS.mcpAppsCallTool,
  WS_METHODS.scheduledTasksUpsert,
  WS_METHODS.scheduledTasksSetEnabled,
  WS_METHODS.scheduledTasksDelete,
  WS_METHODS.scheduledTasksRunNow,
]);

export interface SandboxActivityTracker {
  readonly setThreadActive: (threadId: string, active: boolean) => void;
  readonly recordRpc: (method: string) => void;
  /** A user action that arrived outside the WebSocket RPCs, such as a Client API turn. */
  readonly noteUserAction: () => void;
  readonly snapshot: () => ServiceActivity;
}

export function createSandboxActivityTracker(now: () => number = Date.now): SandboxActivityTracker {
  const activeThreads = new Set<string>();
  let lastActiveAt = now();

  return {
    setThreadActive(threadId, active) {
      if (active) {
        activeThreads.add(threadId);
        return;
      }
      if (activeThreads.delete(threadId)) {
        lastActiveAt = now();
      }
    },
    recordRpc(method) {
      if (USER_ACTION_RPC_METHODS.has(method)) {
        lastActiveAt = now();
      }
    },
    noteUserAction() {
      lastActiveAt = now();
    },
    snapshot() {
      if (activeThreads.size > 0) {
        return { busy: true, idleMs: 0 };
      }
      return { busy: false, idleMs: Math.max(0, now() - lastActiveAt) };
    },
  };
}

export class SandboxActivity extends Context.Service<SandboxActivity, SandboxActivityTracker>()(
  "t3/fide/SandboxActivity",
) {
  static readonly layer = Layer.sync(SandboxActivity, () => createSandboxActivityTracker());
}

/**
 * Route handlers read the HTTP server's context, not the route's own layer, so this hands a
 * route's requests the tracker its layer was given, if any.
 */
export const withSandboxActivityForRequests = <A, E, R>(route: Layer.Layer<A, E, R>) =>
  Layer.unwrap(
    Effect.map(Effect.serviceOption(SandboxActivity), (activity): Layer.Layer<A, E, R> =>
      Option.isNone(activity)
        ? route
        : route.pipe(HttpRouter.provideRequest(Layer.succeed(SandboxActivity, activity.value))),
    ),
  );
