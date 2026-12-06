import { EnvironmentId } from "@t3tools/contracts";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import { describe, expect, it } from "vite-plus/test";

import {
  canUnlinkRelayEnvironment,
  relayAccessAudienceCopy,
  relayAccessBadgeLabel,
  resolveUnavailableAccessState,
  unavailableAccessCopy,
  unlinkRelayDialogCopy,
} from "./fideRelayEnvironmentAccess";

function makeEnvironment(
  overrides: Partial<RelayClientEnvironmentRecord> = {},
): RelayClientEnvironmentRecord {
  return {
    environmentId: EnvironmentId.make("env-1"),
    label: "dev-vm",
    endpoint: {
      httpBaseUrl: "https://env-1.example.test/",
      wsBaseUrl: "wss://env-1.example.test/ws",
      providerKind: "cloudflare_tunnel",
    },
    linkedAt: "2026-11-30T15:00:00.000Z",
    ...overrides,
  };
}

describe("fideRelayEnvironmentAccess", () => {
  it("labels personal and shared Fide Connect modes and hides unknown modes", () => {
    expect(relayAccessBadgeLabel("only_me")).toBe("Only me");
    expect(relayAccessBadgeLabel("workspace_members")).toBe("Shared");
    expect(relayAccessBadgeLabel(undefined)).toBeNull();
  });

  it("respects canManage while allowing older relays without the field", () => {
    expect(canUnlinkRelayEnvironment(makeEnvironment({ canManage: true }))).toBe(true);
    expect(canUnlinkRelayEnvironment(makeEnvironment({ canManage: false }))).toBe(false);
    expect(canUnlinkRelayEnvironment(makeEnvironment())).toBe(true);
  });

  it("tailors unlink dialog copy to the environment sharing scope", () => {
    expect(unlinkRelayDialogCopy(makeEnvironment({ accessMode: "workspace_members" }))).toEqual({
      title: "Unlink dev-vm from Fide Connect?",
      description:
        "This revokes Fide Connect access and removes any managed tunnel for everyone in this workspace. Local connections on devices are not changed.",
    });
    expect(unlinkRelayDialogCopy(makeEnvironment({ accessMode: "only_me" }))).toEqual({
      title: "Unlink dev-vm from Fide Connect?",
      description:
        "This revokes your private Fide Connect access and removes any managed tunnel. Local connections on your devices are not changed.",
    });
    expect(unlinkRelayDialogCopy(makeEnvironment()).description).toContain(
      "Fide Connect access will be revoked",
    );
  });

  it("describes Fide Connect audience for personal and workspace-shared environments", () => {
    expect(
      relayAccessAudienceCopy({ accessMode: "workspace_members", workspaceName: "Acme" }),
    ).toEqual({
      badge: "Shared",
      summary: "Available to workspace members in Acme.",
      showMembersLink: true,
    });
    expect(relayAccessAudienceCopy({ accessMode: "only_me", workspaceName: "Personal" })).toEqual({
      badge: "Only me",
      summary: "Private to your account in Personal.",
      showMembersLink: false,
    });
    expect(relayAccessAudienceCopy({ accessMode: undefined, workspaceName: "Acme" })).toBeNull();
  });

  it("tailors unavailable Sharing & access copy to paused, disconnected, and other environments", () => {
    expect(unavailableAccessCopy({ label: "fide sandbox-1", sandboxStatus: "paused" })).toEqual({
      title: "fide sandbox-1 is paused",
      description:
        "Resume and connect this sandbox in Environments before viewing or changing its access settings.",
    });
    expect(unavailableAccessCopy({ label: "fide sandbox-1", sandboxStatus: "running" })).toEqual({
      title: "fide sandbox-1 is not connected",
      description:
        "Connect this sandbox in Environments before viewing or changing its access settings.",
    });
    expect(unavailableAccessCopy({ label: null, sandboxStatus: null })).toEqual({
      title: "This environment is not available",
      description:
        "Connect or enable this environment in Environments to view or change its access settings.",
    });
  });

  it("keeps deep-linked environments in a loading state until catalog, cloud reconnect, or relay sync settles", () => {
    expect(
      resolveUnavailableAccessState({
        catalogReady: false,
        cloudWorkspaceLoading: false,
        label: null,
        sandboxStatus: null,
        sandboxConnecting: false,
        savedRelayPending: false,
      }),
    ).toMatchObject({ status: "loading", title: "Loading environment…" });

    expect(
      resolveUnavailableAccessState({
        catalogReady: true,
        cloudWorkspaceLoading: true,
        label: null,
        sandboxStatus: null,
        sandboxConnecting: false,
        savedRelayPending: false,
      }),
    ).toMatchObject({ status: "loading", title: "Loading environment…" });

    expect(
      resolveUnavailableAccessState({
        catalogReady: true,
        cloudWorkspaceLoading: false,
        label: "fide sandbox-1",
        sandboxStatus: "running",
        sandboxConnecting: true,
        savedRelayPending: false,
      }),
    ).toMatchObject({ status: "loading", title: "Connecting fide sandbox-1…" });

    expect(
      resolveUnavailableAccessState({
        catalogReady: true,
        cloudWorkspaceLoading: false,
        label: "fide sandbox-1",
        sandboxStatus: "paused",
        sandboxConnecting: true,
        savedRelayPending: false,
      }),
    ).toMatchObject({ status: "unavailable", title: "fide sandbox-1 is paused" });

    expect(
      resolveUnavailableAccessState({
        catalogReady: true,
        cloudWorkspaceLoading: false,
        label: "dev-vm",
        sandboxStatus: null,
        sandboxConnecting: false,
        savedRelayPending: true,
      }),
    ).toMatchObject({ status: "loading", title: "Connecting dev-vm…" });

    expect(
      resolveUnavailableAccessState({
        catalogReady: true,
        cloudWorkspaceLoading: false,
        label: "dev-vm",
        sandboxStatus: null,
        sandboxConnecting: false,
        savedRelayPending: false,
      }),
    ).toMatchObject({ status: "unavailable", title: "dev-vm is not available" });
  });
});
