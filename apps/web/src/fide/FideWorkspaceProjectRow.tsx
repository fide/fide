import { useState } from "react";
import { Button } from "~/components/ui/button";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { Checkbox } from "~/components/ui/checkbox";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useFideCloud } from "./useFideCloud";
import { useFideWorkspaceProjects } from "./FideWorkspaceProjectsProvider";
import { WorkspaceAvatar } from "./WorkspaceAvatar";
import { fideErrorMessage } from "./workspaceApi";
import {
  deriveWorkspaceProjectGroupTarget,
  workspaceIdsForGroup,
  type WorkspaceProjectGroupLike,
} from "./workspaceProjects";

export function FideWorkspaceProjectRow({ group }: { readonly group: WorkspaceProjectGroupLike }) {
  const { isAuthenticated, workspaces } = useFideCloud();
  const { status, rows, retryLoad, toggleGroupWorkspace } = useFideWorkspaceProjects();
  const [busyWorkspaceId, setBusyWorkspaceId] = useState<string | null>(null);

  if (!isAuthenticated || !workspaces || workspaces.length === 0) return null;
  if (!deriveWorkspaceProjectGroupTarget(group)) return null;

  if (status === "error")
    return (
      <SettingsRow
        title="Fide workspaces"
        description="Could not load project assignments."
        control={
          <Button size="sm" variant="outline" onClick={retryLoad}>
            Retry
          </Button>
        }
      />
    );
  const assigned = workspaceIdsForGroup(group, rows);
  const disabled = status !== "ready" || busyWorkspaceId !== null;

  const handleToggle = async (workspacePublicId: string, workspaceName: string) => {
    setBusyWorkspaceId(workspacePublicId);
    try {
      await toggleGroupWorkspace(group, workspacePublicId);
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `Failed to update ${workspaceName}`,
          description: fideErrorMessage(error, "Could not update workspace project membership."),
        }),
      );
    }
    setBusyWorkspaceId(null);
  };

  return (
    <SettingsRow
      title="Fide workspaces"
      description="Choose your personal workspace associations. This does not share files or threads."
      control={
        <div className="flex flex-wrap items-center gap-2">
          {workspaces.map((workspace) => {
            const checked = assigned.has(workspace.publicId);
            return (
              <label
                key={workspace.publicId}
                className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border/80 bg-background px-2.5 py-1.5 text-sm transition-colors hover:bg-accent/60 has-disabled:cursor-default has-disabled:opacity-60"
              >
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={() => {
                    void handleToggle(workspace.publicId, workspace.name);
                  }}
                />
                <WorkspaceAvatar
                  seed={workspace.publicId}
                  icon={workspace.icon}
                  className="size-4 shrink-0"
                />
                <span className="max-w-40 truncate">{workspace.name}</span>
              </label>
            );
          })}
        </div>
      }
    />
  );
}
