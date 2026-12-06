import { type CloudConnectionSelection, createCloudConnections } from "./cloudConnections";
import {
  browserHiddenEnvironmentStore,
  createHiddenEnvironments,
  HIDDEN_ENVIRONMENTS_KEY,
} from "./hiddenEnvironments";
import {
  connectionKey,
  createWorkspaceConnections,
  type WorkspaceConnectionSnapshot,
} from "./workspaceConnections";

export const workspaceConnections = createWorkspaceConnections(
  createHiddenEnvironments(browserHiddenEnvironmentStore),
);

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === HIDDEN_ENVIRONMENTS_KEY) {
      workspaceConnections.refreshHidden();
    }
  });
}

/** The sandboxes saved in a workspace that this device does not hide. */
export function savedSandboxSelections(
  snapshot: WorkspaceConnectionSnapshot | null,
): readonly CloudConnectionSelection[] {
  if (snapshot === null) return [];
  return snapshot.saved
    .filter(
      (row) => row.kind === "sandbox" && !snapshot.hidden.has(connectionKey("sandbox", row.id)),
    )
    .map((row) => ({
      userId: snapshot.userId,
      workspacePublicId: snapshot.workspacePublicId,
      publicId: row.id,
    }));
}

export const cloudConnections = createCloudConnections({
  remember: (selection, label) => {
    if (workspaceConnections.isSaved("sandbox", selection.publicId)) {
      workspaceConnections.show("sandbox", selection.publicId);
      return;
    }
    workspaceConnections.inBackground(
      "Could not save the sandbox to your workspace",
      workspaceConnections.add("sandbox", selection.publicId, label),
    );
  },
  forget: (selection) => workspaceConnections.remove("sandbox", selection.publicId),
  hide: (selection) => workspaceConnections.hide("sandbox", selection.publicId),
});
