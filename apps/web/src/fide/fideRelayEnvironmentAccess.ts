import type {
  RelayClientEnvironmentAccessMode,
  RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";

export function relayAccessBadgeLabel(
  accessMode: RelayClientEnvironmentAccessMode | undefined,
): string | null {
  switch (accessMode) {
    case "only_me":
      return "Only me";
    case "workspace_members":
      return "Shared";
    case undefined:
      return null;
  }
}

export function canUnlinkRelayEnvironment(
  environment: Pick<RelayClientEnvironmentRecord, "canManage">,
): boolean {
  return environment.canManage !== false;
}

export function unlinkRelayDialogCopy(
  environment: Pick<RelayClientEnvironmentRecord, "label" | "accessMode">,
): {
  readonly title: string;
  readonly description: string;
} {
  const title = `Unlink ${environment.label} from Fide Connect?`;
  if (environment.accessMode === "workspace_members") {
    return {
      title,
      description:
        "This revokes Fide Connect access and removes any managed tunnel for everyone in this workspace. Local connections on devices are not changed.",
    };
  }
  if (environment.accessMode === "only_me") {
    return {
      title,
      description:
        "This revokes your private Fide Connect access and removes any managed tunnel. Local connections on your devices are not changed.",
    };
  }
  return {
    title,
    description:
      "Fide Connect access will be revoked and any managed tunnel will be removed. Local connections on your devices are not changed.",
  };
}

export function relayAccessAudienceCopy(input: {
  readonly accessMode: RelayClientEnvironmentAccessMode | undefined;
  readonly workspaceName: string | null;
}): {
  readonly badge: string;
  readonly summary: string;
  readonly showMembersLink: boolean;
} | null {
  const inWorkspace = input.workspaceName ? ` in ${input.workspaceName}` : "";
  switch (input.accessMode) {
    case "workspace_members":
      return {
        badge: "Shared",
        summary: `Available to workspace members${inWorkspace}.`,
        showMembersLink: true,
      };
    case "only_me":
      return {
        badge: "Only me",
        summary: `Private to your account${inWorkspace}.`,
        showMembersLink: false,
      };
    case undefined:
      return null;
  }
}

export function unavailableAccessCopy(input: {
  readonly label: string | null;
  readonly sandboxStatus: string | null;
}): {
  readonly title: string;
  readonly description: string;
} {
  const name = input.label ?? "This environment";
  if (input.sandboxStatus === "paused" || input.sandboxStatus === "pausing") {
    return {
      title: `${name} is paused`,
      description:
        "Resume and connect this sandbox in Environments before viewing or changing its access settings.",
    };
  }
  if (input.sandboxStatus !== null) {
    return {
      title: `${name} is not connected`,
      description:
        "Connect this sandbox in Environments before viewing or changing its access settings.",
    };
  }
  return {
    title: `${name} is not available`,
    description:
      "Connect or enable this environment in Environments to view or change its access settings.",
  };
}

export interface UnavailableAccessResolutionInput {
  readonly catalogReady: boolean;
  readonly cloudWorkspaceLoading: boolean;
  readonly label: string | null;
  readonly sandboxStatus: string | null;
  readonly sandboxConnecting: boolean;
  readonly savedRelayPending: boolean;
}

export type UnavailableAccessState =
  | { readonly status: "loading"; readonly title: string; readonly description: string }
  | { readonly status: "unavailable"; readonly title: string; readonly description: string };

/**
 * Decides whether a deep-linked `/settings/access?machine=…` environment is still resolving from
 * local catalog, cloud sandbox reconnect, or saved relay reconciliation before showing it as unavailable.
 */
export function resolveUnavailableAccessState(
  input: UnavailableAccessResolutionInput,
): UnavailableAccessState {
  if (!input.catalogReady || input.cloudWorkspaceLoading) {
    return {
      status: "loading",
      title: input.label ? `Loading ${input.label}…` : "Loading environment…",
      description: "Checking saved environments before opening Sharing & access.",
    };
  }
  if (
    input.sandboxStatus !== null &&
    input.sandboxStatus !== "paused" &&
    input.sandboxStatus !== "pausing" &&
    input.sandboxConnecting
  ) {
    const name = input.label ?? "this sandbox";
    return {
      status: "loading",
      title: `Connecting ${name}…`,
      description: "Waiting for this sandbox to reconnect before opening Sharing & access.",
    };
  }
  if (input.sandboxStatus === null && input.savedRelayPending) {
    const name = input.label ?? "this environment";
    return {
      status: "loading",
      title: `Connecting ${name}…`,
      description: "Waiting for this saved Fide Connect environment to register.",
    };
  }
  return {
    status: "unavailable",
    ...unavailableAccessCopy({
      label: input.label,
      sandboxStatus: input.sandboxStatus,
    }),
  };
}
