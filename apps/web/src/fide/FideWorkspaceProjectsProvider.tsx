import { useMutation, useQuery } from "convex/react";
import { createContext, type ReactNode, use, useEffect, useRef, useState } from "react";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useProjects } from "~/state/entities";
import { useFideCloud } from "./useFideCloud";
import {
  fideApi,
  fideErrorMessage,
  type FideWorkspaceProject,
  type FideWorkspaceProjectKind,
} from "./workspaceApi";
import {
  createWorkspaceProjectRekeyTracker,
  deriveWorkspaceProjectGroupTarget,
  findWorkspaceProjectRekeys,
  workspaceIdsForGroup,
  type WorkspaceProjectGroupLike,
} from "./workspaceProjects";

export type WorkspaceProjectsStatus = "unavailable" | "loading" | "ready" | "error";

export interface FideWorkspaceProjectsContextValue {
  readonly status: WorkspaceProjectsStatus;
  readonly rows: readonly FideWorkspaceProject[];
  readonly retryLoad: () => void;
  readonly toggleGroupWorkspace: (
    group: WorkspaceProjectGroupLike,
    workspacePublicId: string,
    options?: { readonly notifyOnError?: boolean },
  ) => Promise<void>;
}

const EMPTY_ROWS: readonly FideWorkspaceProject[] = [];

const DEFAULT_CONTEXT: FideWorkspaceProjectsContextValue = {
  status: "unavailable",
  rows: EMPTY_ROWS,
  retryLoad: () => {},
  toggleGroupWorkspace: async () => {},
};

const FideWorkspaceProjectsContext =
  createContext<FideWorkspaceProjectsContextValue>(DEFAULT_CONTEXT);

export function useFideWorkspaceProjects(): FideWorkspaceProjectsContextValue {
  return use(FideWorkspaceProjectsContext);
}

function FideWorkspaceProjectsInner({
  status,
  rows,
  retryLoad,
  addMutation,
  removeMutation,
  rekeyMutation,
  children,
}: {
  readonly status: WorkspaceProjectsStatus;
  readonly rows: readonly FideWorkspaceProject[];
  readonly retryLoad: () => void;
  readonly addMutation:
    | ((args: {
        workspacePublicId: string;
        projectKey: string;
        kind: FideWorkspaceProjectKind;
        label: string;
      }) => Promise<null>)
    | null;
  readonly removeMutation:
    | ((args: { workspacePublicId: string; projectKey: string }) => Promise<null>)
    | null;
  readonly rekeyMutation:
    | ((args: {
        fromProjectKey: string;
        toProjectKey: string;
        toKind: FideWorkspaceProjectKind;
        label?: string;
      }) => Promise<{ moved: number; merged: number }>)
    | null;
  readonly children: ReactNode;
}) {
  const { isAuthenticated } = useFideCloud();
  const projects = useProjects();
  const rekeyTrackerRef = useRef(createWorkspaceProjectRekeyTracker());

  // Carry local project assignments over automatically when a folder gains a Git remote.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles local project keys with Convex when repository identity appears
  useEffect(() => {
    if (status !== "ready" || !rekeyMutation || !isAuthenticated) return;
    const plans = findWorkspaceProjectRekeys(projects, rows);
    if (plans.length === 0) return;
    const tracker = rekeyTrackerRef.current;
    for (const plan of plans) {
      if (!tracker.tryStart(plan)) continue;
      void rekeyMutation({
        fromProjectKey: plan.fromProjectKey,
        toProjectKey: plan.toProjectKey,
        toKind: plan.toKind,
        label: plan.label,
      })
        .catch(() => {
          // Local key matching still keeps the project visible; retry happens on next project update.
        })
        .finally(() => {
          tracker.finish(plan);
        });
    }
  }, [isAuthenticated, projects, rekeyMutation, rows, status]);

  const addProjectToWorkspace = useStableCallback(
    async (input: {
      readonly workspacePublicId: string;
      readonly projectKey: string;
      readonly kind: FideWorkspaceProjectKind;
      readonly label: string;
    }) => {
      if (!addMutation) {
        throw new Error("Fide workspaces require VITE_CONVEX_URL to be configured.");
      }
      await addMutation(input);
    },
  );

  const removeProjectFromWorkspace = useStableCallback(
    async (input: { readonly workspacePublicId: string; readonly projectKey: string }) => {
      if (!removeMutation) {
        throw new Error("Fide workspaces require VITE_CONVEX_URL to be configured.");
      }
      await removeMutation(input);
    },
  );

  const toggleGroupWorkspace = useStableCallback(
    async (
      group: WorkspaceProjectGroupLike,
      workspacePublicId: string,
      options?: { readonly notifyOnError?: boolean },
    ) => {
      const target = deriveWorkspaceProjectGroupTarget(group);
      if (!target) return;
      const assigned = workspaceIdsForGroup(group, rows).has(workspacePublicId);
      try {
        if (assigned) {
          const keysToRemove = rows
            .filter(
              (row) =>
                row.workspacePublicId === workspacePublicId && target.matchKeys.has(row.projectKey),
            )
            .map((row) => row.projectKey);
          await Promise.all(
            (keysToRemove.length > 0 ? keysToRemove : [target.key]).map((projectKey) =>
              removeProjectFromWorkspace({ workspacePublicId, projectKey }),
            ),
          );
        } else {
          await addProjectToWorkspace({
            workspacePublicId,
            projectKey: target.key,
            kind: target.kind,
            label: target.label,
          });
        }
      } catch (error) {
        if (options?.notifyOnError) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to update workspace",
              description: fideErrorMessage(
                error,
                "Could not update workspace project membership.",
              ),
            }),
          );
          return;
        }
        throw error;
      }
    },
  );

  const value: FideWorkspaceProjectsContextValue = {
    status,
    rows,
    retryLoad,
    toggleGroupWorkspace,
  };

  return <FideWorkspaceProjectsContext value={value}>{children}</FideWorkspaceProjectsContext>;
}

function FideWorkspaceProjectsQueryBridge({
  retryLoad,
  children,
}: {
  readonly retryLoad: () => void;
  readonly children: ReactNode;
}) {
  const { isAuthenticated } = useFideCloud();
  const queriedRows = useQuery(
    fideApi.workspaceProjects.listForUser,
    isAuthenticated ? {} : "skip",
  );
  const addMutation = useMutation(fideApi.workspaceProjects.add);
  const removeMutation = useMutation(fideApi.workspaceProjects.remove);
  const rekeyMutation = useMutation(fideApi.workspaceProjects.rekey);

  const status: WorkspaceProjectsStatus = !isAuthenticated
    ? "unavailable"
    : queriedRows === undefined
      ? "loading"
      : "ready";

  return (
    <FideWorkspaceProjectsInner
      status={status}
      rows={isAuthenticated && queriedRows ? queriedRows : EMPTY_ROWS}
      retryLoad={retryLoad}
      addMutation={addMutation}
      removeMutation={removeMutation}
      rekeyMutation={rekeyMutation}
    >
      {children}
    </FideWorkspaceProjectsInner>
  );
}

export function FideWorkspaceProjectsProvider({ children }: { readonly children: ReactNode }) {
  const { convexConfigured, isAuthenticated, session } = useFideCloud();
  const [retryKey, setRetryKey] = useState(0);
  const retryLoad = useStableCallback(() => {
    setRetryKey((current) => current + 1);
  });

  if (!convexConfigured || !isAuthenticated) {
    return (
      <FideWorkspaceProjectsInner
        status="unavailable"
        rows={EMPTY_ROWS}
        retryLoad={retryLoad}
        addMutation={null}
        removeMutation={null}
        rekeyMutation={null}
      >
        {children}
      </FideWorkspaceProjectsInner>
    );
  }

  return (
    <RenderErrorBoundary
      resetKeys={[session.id, retryKey]}
      fallback={
        <FideWorkspaceProjectsInner
          status="error"
          rows={EMPTY_ROWS}
          retryLoad={retryLoad}
          addMutation={null}
          removeMutation={null}
          rekeyMutation={null}
        >
          {children}
        </FideWorkspaceProjectsInner>
      }
    >
      <FideWorkspaceProjectsQueryBridge retryLoad={retryLoad}>
        {children}
      </FideWorkspaceProjectsQueryBridge>
    </RenderErrorBoundary>
  );
}
