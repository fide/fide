import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { useState } from "react";

import { RadioGroup } from "~/components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import type { CliAccessMode } from "./convexApi";
import { chooseConnectTarget, type ConnectTarget } from "./fideConnect";
import { FideField } from "./FideField";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";

const ACCESS_MODES: ReadonlyArray<{
  readonly mode: CliAccessMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "only_me",
    label: "Only me",
    description: "Private to you in this workspace.",
  },
  {
    mode: "workspace_members",
    label: "Workspace members",
    description: "Shared with everyone in this workspace.",
  },
];

const OWNERS_ONLY = "Only a workspace owner can share a machine with the workspace.";

/**
 * The workspace and access mode a person is choosing for the machine they are approving. The
 * workspace starts as the active one, and sharing resets to `Only me` whenever the workspace
 * changes, so it is always a choice made for the workspace on screen.
 */
export function useFideConnectTarget() {
  const { workspaces, workspace: activeWorkspace } = useFideActiveWorkspace();
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [requestedMode, setRequestedMode] = useState<CliAccessMode>("only_me");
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
    accessMode: choice?.accessMode ?? "only_me",
    /** Null until a workspace is chosen, which is when approving can start. */
    target,
    selectWorkspace: (publicId: string) => {
      setSelectedWorkspaceId(publicId);
      setRequestedMode("only_me");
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
        <RadioGroup
          aria-labelledby={accessLabelId}
          value={accessMode}
          disabled={disabled}
          onValueChange={(value) => state.selectAccessMode(value as CliAccessMode)}
        >
          {ACCESS_MODES.map(({ mode, label, description }) => {
            const selected = mode === accessMode;
            const unavailable = mode === "workspace_members" && !canShare;
            return (
              <RadioPrimitive.Root
                key={mode}
                value={mode}
                disabled={unavailable}
                className={cn(
                  "flex cursor-pointer flex-col items-start rounded-lg border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow]",
                  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  "data-disabled:cursor-not-allowed data-disabled:opacity-64",
                  selected
                    ? "border-primary bg-background ring-2 ring-inset ring-primary/25"
                    : "border-border bg-background hover:bg-muted/50",
                )}
              >
                <span className="text-sm font-medium text-foreground">{label}</span>
                <span className="text-xs text-muted-foreground">
                  {unavailable ? OWNERS_ONLY : description}
                </span>
              </RadioPrimitive.Root>
            );
          })}
        </RadioGroup>
        {accessMode === "workspace_members" ? (
          <p
            role="note"
            className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
          >
            Teammates can only run direct turns with a Console API key, Amazon Bedrock, or Google
            Vertex configured directly inside this machine (never stored by Fide). As the machine
            owner, you can still use your own OAuth login; teammates can use commercial providers,
            suggest a message, or hand off the thread to their own environment.
          </p>
        ) : null}
      </div>
    </>
  );
}
