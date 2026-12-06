import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useState } from "react";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";

const FAILURE_TITLE = "Could not open agent thread";

const reportFailure = (description: string) =>
  toastManager.add(stackedThreadToast({ type: "error", title: FAILURE_TITLE, description }));

/**
 * Opens a draft thread with a prefilled prompt on the environment that owns a tool, in its
 * project when there is one and otherwise in the environment's no-project workspace. The
 * user reviews and sends the prompt; nothing runs until then.
 */
export function useAskAgent() {
  const handleNewThread = useNewThreadHandler();
  const { scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const [opening, setOpening] = useState(false);

  const canOpen = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
    projectId !== null || scratchWorkspaceRootFor(environmentId) !== null;

  const openIn = async (
    environmentId: EnvironmentId,
    projectId: ProjectId | null,
    prompt: string,
  ): Promise<boolean> => {
    if (projectId !== null) {
      return (
        (await handleNewThread(scopeProjectRef(environmentId, projectId), { prompt })) !== null
      );
    }
    if (scratchWorkspaceRootFor(environmentId) === null) {
      reportFailure("This environment can't start threads without a project.");
      return false;
    }
    // Reports its own failure.
    const project = await openScratchProject(environmentId, FAILURE_TITLE);
    if (project === null) return false;
    return (
      (await handleNewThread(scopeProjectRef(project.environmentId, project.id), { prompt })) !==
      null
    );
  };

  /** True once the draft is open, so a dialog that asked can close. */
  const openDraft = (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly prompt: string;
  }): Promise<boolean> => {
    setOpening(true);
    return openIn(input.environmentId, input.projectId, input.prompt)
      .catch((error: unknown) => {
        reportFailure(thrownErrorMessage(error) ?? "An error occurred.");
        return false;
      })
      .then((opened) => {
        setOpening(false);
        return opened;
      });
  };

  return { canOpen, openDraft, opening };
}
