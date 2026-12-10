import { useState } from "react";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import type { AccessMode } from "./convexApi";
import { FideAccessModeCards, FideSharedProviderNote } from "./FideAccessModeChoice";
import { chooseConnectTarget, type ConnectTarget } from "./fideConnect";
import { FideField } from "./FideField";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";

const ACCESS_MODE_DESCRIPTIONS: Record<AccessMode, string> = {
  personal: "Only you; your provider sign-in works.",
  shared: "Workspace members; teammates need an API key, Bedrock, or Vertex.",
};

const OWNERS_ONLY = "Only a workspace owner can share a machine with the workspace.";

/**
 * The workspace and access mode a person is choosing for the machine they are approving. The
 * workspace starts as the active one, and sharing resets to `Personal` whenever the workspace
 * changes, so it is always a choice made for the workspace on screen.
 */
export function useFideConnectTarget() {
  const { workspaces, workspace: activeWorkspace } = useFideActiveWorkspace();
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [requestedMode, setRequestedMode] = useState<AccessMode>("personal");
  const choice = workspaces
    ? chooseConnectTarget(
        workspaces,
        activeWorkspace?.publicId ?? null,
        selectedWorkspaceId,
        requestedMode,
      )
    : null;
  const workspace = choice?.workspace ?? null;
  const target: ConnectTarget | null =
    workspace && choice
      ? { workspacePublicId: workspace.publicId, accessMode: choice.accessMode }
      : null;
  return {
    /** Undefined while the account's workspaces load. */
    workspaces,
    workspace,
    accessMode: choice?.accessMode ?? "personal",
    /** Null until a workspace is chosen, which is when approving can start. */
    target,
    selectWorkspace: (publicId: string) => {
      setSelectedWorkspaceId(publicId);
      setRequestedMode("personal");
    },
    selectAccessMode: setRequestedMode,
  };
}

export type FideConnectTargetState = ReturnType<typeof useFideConnectTarget>;

/** Picks the workspace the machine links to and who in it can use the machine. */
export function FideConnectTargetFields({
  state,
  disabled,
  idPrefix,
}: {
  readonly state: FideConnectTargetState;
  readonly disabled: boolean;
  readonly idPrefix: string;
}) {
  const { workspaces, workspace, accessMode } = state;
  if (!workspaces) {
    return <p className="text-sm text-muted-foreground">Loading your workspaces…</p>;
  }
  if (!workspace) {
    return (
      <p role="alert" className="text-sm text-destructive">
        You are not in a workspace yet. Create or join one in Fide, then connect again.
      </p>
    );
  }
  const canShare = workspace.role === "owner";
  const accessLabelId = `${idPrefix}-access`;
  return (
    <>
      <FideField id={`${idPrefix}-workspace`} label="Workspace">
        <Select
          value={workspace.publicId}
          onValueChange={(value) => {
            if (value) state.selectWorkspace(value);
          }}
          disabled={disabled}
        >
          <SelectTrigger id={`${idPrefix}-workspace`}>
            <SelectValue>{workspace.name}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {workspaces.map((option) => (
              <SelectItem key={option.publicId} value={option.publicId}>
                {option.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </FideField>
      <div className="flex flex-col gap-1.5">
        <span id={accessLabelId} className="text-sm font-medium">
          Who can use this machine
        </span>
        <FideAccessModeCards
          labelId={accessLabelId}
          value={accessMode}
          disabled={disabled}
          descriptions={ACCESS_MODE_DESCRIPTIONS}
          sharedUnavailableReason={canShare ? null : OWNERS_ONLY}
          onChange={state.selectAccessMode}
        />
        {accessMode === "shared" ? <FideSharedProviderNote subject="machine" /> : null}
      </div>
    </>
  );
}
