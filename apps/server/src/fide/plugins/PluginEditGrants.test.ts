import {
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RuntimePolicy from "../../orchestration-v2/RuntimePolicy.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";
import { makeAddPluginEditRoots, PluginEditGrants } from "./PluginEditGrants.ts";

const threadId = ThreadId.make("thread-edit");
const base = {
  folders: [{ name: "docs", path: "/elsewhere/docs", isGitRepository: true }],
  extraRoots: ["/elsewhere/docs"],
};

it.effect("leaves the workspace unchanged without the PluginEditGrants service", () =>
  Effect.gen(function* () {
    const addPluginEditRoots = yield* makeAddPluginEditRoots;
    assert.strictEqual(yield* addPluginEditRoots(threadId, base), base);
    assert.isUndefined(yield* addPluginEditRoots(threadId, undefined));
  }),
);

it.effect("adds granted plugin roots once, even when a folder already covers one", () =>
  Effect.gen(function* () {
    const grants = yield* PluginEditGrants;
    yield* grants.grant(threadId, "dice", "/plugins/dice");
    yield* grants.grant(threadId, "docs", "/elsewhere/docs");
    const addPluginEditRoots = yield* makeAddPluginEditRoots;

    assert.deepEqual(yield* addPluginEditRoots(threadId, base), {
      folders: [...base.folders, { name: "dice", path: "/plugins/dice", isGitRepository: false }],
      extraRoots: ["/elsewhere/docs", "/plugins/dice"],
    });
    assert.deepEqual(yield* addPluginEditRoots(threadId, undefined), {
      folders: [
        { name: "dice", path: "/plugins/dice", isGitRepository: false },
        { name: "docs", path: "/elsewhere/docs", isGitRepository: false },
      ],
      extraRoots: ["/plugins/dice", "/elsewhere/docs"],
    });
    assert.strictEqual(yield* addPluginEditRoots(ThreadId.make("thread-other"), base), base);
  }).pipe(Effect.provide(PluginEditGrants.layer)),
);

const projectId = ProjectId.make("project:runtime-policy");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.5",
} satisfies ModelSelection;

const makeThread = (now: DateTime.Utc, id: ThreadId): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id,
  projectId,
  title: "Runtime policy",
  providerInstanceId: modelSelection.instanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const layerRuntimePolicy = RuntimePolicy.layerFromProjectStore.pipe(
  Layer.provide(ServerSettings.layerTest({})),
  Layer.provide(
    Layer.succeed(WorkspaceFolders.WorkspaceFolders, {
      forThread: () => Effect.succeed(base),
    } as unknown as WorkspaceFolders.WorkspaceFolders["Service"]),
  ),
  Layer.provide(
    Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: () => Effect.undefined,
    } as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]),
  ),
  Layer.provide(
    Layer.succeed(ProjectStore.ProjectStoreV2, {
      get: () => Effect.succeedSome({ workspaceRoot: "/project-root" }),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
  ),
);

it.layer(
  Layer.mergeAll(
    layerRuntimePolicy.pipe(Layer.provide(PluginEditGrants.layer)),
    PluginEditGrants.layer,
  ),
)("RuntimePolicyV2 with thread-scoped PluginEditGrants", (it) => {
  it.effect("grants extraRoots only to the thread that requested plugin editing", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const grants = yield* PluginEditGrants;
      const now = yield* DateTime.now;
      const threadA = makeThread(now, ThreadId.make("thread-edit-a"));
      const threadB = makeThread(now, ThreadId.make("thread-edit-b"));

      yield* grants.grant(threadA.id, "dice", "/plugins/dice");

      const resolvedA = yield* policy.resolve({ thread: threadA, modelSelection });
      const resolvedB = yield* policy.resolve({ thread: threadB, modelSelection });

      assert.deepEqual(resolvedA.workspace?.extraRoots, ["/elsewhere/docs", "/plugins/dice"]);
      assert.deepEqual(resolvedB.workspace?.extraRoots, ["/elsewhere/docs"]);
    }),
  );
});
