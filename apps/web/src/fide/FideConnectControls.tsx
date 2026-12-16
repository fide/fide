import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { hasRelayRoute } from "@t3tools/client-runtime/connection";
import { findErrorTraceId, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type ManagedRelaySession,
  managedRelaySessionAtom,
  setRelayEnvironmentAccessMode,
} from "@t3tools/client-runtime/relay";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import type {
  RelayClientEnvironmentAccessMode,
  RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAction } from "convex/react";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { EllipsisIcon, ShieldCheckIcon, UnlinkIcon } from "lucide-react";
import { type ReactNode, useContext, useRef, useState } from "react";

import {
  deregisterManagedRelayEnvironmentCommand,
  refreshManagedTunnelUsage,
} from "~/cloud/managedRelayState";
import { hasCloudPublicConfig, resolveCloudPublicConfig } from "~/cloud/publicConfig";
import { relayFailureReason } from "~/cloud/relayFailureReason";
import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { RELAY_ROUTE_ID } from "./workspaceConnectionCatalog";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useMessages } from "gt-react";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { runtime } from "~/lib/runtime";
import {
  type EnvironmentPresentation,
  useRelayEnvironmentDiscovery,
  useRetainedRelayEnvironments,
} from "~/state/environments";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { workspaceConnections } from "./cloudConnectionState";
import { type AccessMode, cloudApi, cloudErrorMessage } from "./convexApi";
import {
  ACCESS_MODE_LABELS,
  FideAccessModeToggle,
  SHARED_MCP_WARNING,
} from "./FideAccessModeChoice";
import {
  useFideCloudSandbox,
  useFideCloudSandboxConnecting,
  useFideCloudScopeWorkspaceId,
} from "./FideCloudConnectionScope";
import { fideCloudAuth } from "./FideCloudProvider";
import { fideRelayAccountId } from "./fideRelayAccount";
import {
  canUnlinkRelayEnvironment,
  relayAccessAudienceCopy,
  relayAccessBadgeLabel,
  resolveUnavailableAccessState,
  unlinkRelayDialogCopy,
} from "./fideRelayEnvironmentAccess";
import {
  useFideRelayReconcileStatus,
  useWorkspaceConnections,
} from "./FideWorkspaceConnectionSync";
import { useFideAccountId } from "./useFideAccountId";
import { useFideActiveWorkspace } from "./useFideActiveWorkspace";
import { describeFailure } from "./plugins/pluginScope";

function useUnlinkFideRelayEnvironment() {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const session = useAtomValue(managedRelaySessionAtom);
  const accountId = session?.accountId ?? null;
  const deregisterEnvironment = useAtomCommand(deregisterManagedRelayEnvironmentCommand, {
    reportFailure: false,
  });
  const removeRelayRoute = useAtomCommand(environmentCatalog.removeRoute);
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });
  const [unlinkingId, setUnlinkingId] = useState<EnvironmentId | null>(null);
  const busyRef = useRef(false);

  const unlink = async (environment: RelayClientEnvironmentRecord): Promise<boolean> => {
    if (!accountId || busyRef.current) return false;
    busyRef.current = true;
    setUnlinkingId(environment.environmentId);
    const result = await deregisterEnvironment({
      accountId,
      environmentId: environment.environmentId,
    });
    busyRef.current = false;
    setUnlinkingId(null);

    if (result._tag === "Success") {
      const entry = registry
        .get(environmentCatalog.catalogValueAtom)
        .entries.get(environment.environmentId);
      if (entry !== undefined && hasRelayRoute(entry)) {
        void removeRelayRoute({
          environmentId: environment.environmentId,
          routeId: RELAY_ROUTE_ID,
        });
      } else if (
        workspaceConnections
          .current()
          ?.saved.some((row) => row.kind === "relay" && row.id === environment.environmentId)
      ) {
        workspaceConnections.inBackground(
          `Could not remove ${environment.label}`,
          workspaceConnections.remove("relay", environment.environmentId),
        );
      }
      refreshManagedTunnelUsage();
      void refreshRelayEnvironments();
      toastManager.add({
        type: "success",
        title: "Unlinked from Fide Connect",
        description: `Fide Connect access for ${environment.label} was revoked.`,
      });
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;

    refreshManagedTunnelUsage();
    const cause = squashAtomCommandFailure(result);
    const message =
      relayFailureReason(cause, m) ??
      thrownErrorMessage(cause, m) ??
      "Could not unlink the environment from Fide Connect.";
    const traceId = findErrorTraceId(cause);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not unlink from Fide Connect",
        description: message,
        ...(traceId
          ? {
              actionProps: {
                children: "Copy trace ID",
                onClick: () => void navigator.clipboard?.writeText(traceId),
              },
              actionVariant: "outline",
            }
          : {}),
        data: { hideCopyButton: true },
      }),
    );
    return false;
  };

  return { accountId, unlinkingId, unlink };
}

export function FideRelayAccessBadge({
  accessMode,
}: {
  readonly accessMode: RelayClientEnvironmentAccessMode | undefined;
}) {
  const label = relayAccessBadgeLabel(accessMode);
  if (label === null) return null;
  return (
    <Badge size="sm" variant="outline">
      {label}
    </Badge>
  );
}

export function FideSavedRelayAccessBadge({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const retained = useRetainedRelayEnvironments();
  return <FideRelayAccessBadge accessMode={retained.get(environmentId)?.environment.accessMode} />;
}

function FideUnlinkRelayDialog({
  environment,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly environment: RelayClientEnvironmentRecord | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (environment: RelayClientEnvironmentRecord) => void;
}) {
  // Keep the closing dialog's text while it animates out.
  const [shown, setShown] = useState(environment);
  if (environment !== null && environment !== shown) {
    setShown(environment);
  }
  const copy = shown ? unlinkRelayDialogCopy(shown) : null;

  return (
    <AlertDialog
      open={environment !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy?.title ?? "Unlink from Fide Connect?"}</AlertDialogTitle>
          <AlertDialogDescription>{copy?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
            Cancel
          </AlertDialogClose>
          <Button
            variant="destructive"
            disabled={busy || environment === null}
            onClick={() => {
              if (environment) onConfirm(environment);
            }}
          >
            {busy ? "Unlinking…" : "Unlink"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/**
 * Adds "Unlink from Fide Connect…" to an added environment's row menu when the environment is
 * linked on Fide Connect and the caller is allowed to unlink it. Render `dialog` outside `<Menu>`.
 */
export function useFideRelayUnlinkAction(environmentId: EnvironmentId) {
  const retained = useRetainedRelayEnvironments();
  const environment = retained.get(environmentId)?.environment ?? null;
  const { accountId, unlinkingId, unlink } = useUnlinkFideRelayEnvironment();
  const [confirming, setConfirming] = useState(false);

  const manageable = Boolean(
    accountId && environment !== null && canUnlinkRelayEnvironment(environment),
  );
  const busy = environment !== null && unlinkingId === environment.environmentId;

  return {
    menuItem: manageable ? (
      <MenuItem variant="destructive" disabled={busy} onClick={() => setConfirming(true)}>
        <UnlinkIcon />
        {busy ? "Unlinking…" : "Unlink from Fide Connect…"}
      </MenuItem>
    ) : null,
    dialog: (
      <FideUnlinkRelayDialog
        environment={confirming && manageable ? environment : null}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={(selected) => {
          void unlink(selected).then((ok) => {
            if (ok) setConfirming(false);
          });
        }}
      />
    ),
  };
}

export function FideDiscoveredRelayMenu({
  environment,
}: {
  readonly environment: RelayClientEnvironmentRecord;
}) {
  const { accountId, unlinkingId, unlink } = useUnlinkFideRelayEnvironment();
  const [confirming, setConfirming] = useState(false);

  if (!accountId || !canUnlinkRelayEnvironment(environment)) return null;
  const busy = unlinkingId === environment.environmentId;

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              disabled={busy}
              aria-label={`More actions for ${environment.label}`}
            />
          }
        >
          <EllipsisIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem variant="destructive" onClick={() => setConfirming(true)}>
            <UnlinkIcon />
            Unlink from Fide Connect…
          </MenuItem>
        </MenuPopup>
      </Menu>
      <FideUnlinkRelayDialog
        environment={confirming ? environment : null}
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={(selected) => {
          void unlink(selected).then((ok) => {
            if (ok) setConfirming(false);
          });
        }}
      />
    </>
  );
}

/** Opens `/settings/access` directly for `environmentId` from an environment row's menu. */
export function FideSharingAccessMenuItem({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  return (
    <MenuItem
      onClick={() => void navigate({ to: "/settings/access", search: { machine: environmentId } })}
    >
      <ShieldCheckIcon />
      {gt({ context: "settings navigation item" })`Sharing & access`}
    </MenuItem>
  );
}

/**
 * Shown on `/settings/access?machine=…` when the requested environment is not in the catalog yet:
 * shows a loading state while local or cloud sources are still resolving, then explains why it is
 * unavailable so the page never silently switches to pairing and revocation controls for another one.
 */
export function FideUnavailableAccessEnvironment({
  environmentId,
  catalogReady,
  candidates,
  onSelectEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly catalogReady: boolean;
  readonly candidates: ReadonlyArray<EnvironmentPresentation>;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  if (!fideCloudAuth) {
    return (
      <UnavailableAccessView
        state={resolveUnavailableAccessState({
          catalogReady,
          cloudWorkspaceLoading: false,
          label: null,
          sandboxStatus: null,
          sandboxConnecting: false,
          savedRelayPending: false,
        })}
        candidates={candidates}
        onSelectEnvironment={onSelectEnvironment}
      />
    );
  }
  return (
    <FideCloudUnavailableAccessEnvironment
      environmentId={environmentId}
      catalogReady={catalogReady}
      candidates={candidates}
      onSelectEnvironment={onSelectEnvironment}
    />
  );
}

function FideCloudUnavailableAccessEnvironment({
  environmentId,
  catalogReady,
  candidates,
  onSelectEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly catalogReady: boolean;
  readonly candidates: ReadonlyArray<EnvironmentPresentation>;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const { accountId, relayUserId, sessionFailed } = useFideAccountId();
  const { workspaces, workspace } = useFideActiveWorkspace();
  const cloudScopeWorkspaceId = useFideCloudScopeWorkspaceId();
  const sandbox = useFideCloudSandbox(environmentId);
  const sandboxConnecting = useFideCloudSandboxConnecting(environmentId);
  const connections = useWorkspaceConnections();
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const discovery = useRelayEnvironmentDiscovery();
  const retained = useRetainedRelayEnvironments();
  const workspacePublicId = workspace?.publicId ?? null;
  const relayReconcileStatus = useFideRelayReconcileStatus(environmentId, workspacePublicId);

  const authLoading =
    !sessionFailed && (accountId === undefined || (accountId !== null && workspaces === undefined));
  const workspaceScopeLoading =
    typeof accountId === "string" &&
    workspacePublicId !== null &&
    (cloudScopeWorkspaceId !== workspacePublicId ||
      connections === null ||
      connections.workspacePublicId !== workspacePublicId);
  const cloudWorkspaceLoading = authLoading || workspaceScopeLoading;

  const expectedRelayAccountId = fideRelayAccountId(relayUserId, workspacePublicId);
  const relayMatchesWorkspace =
    expectedRelayAccountId !== null &&
    expectedRelayAccountId !== undefined &&
    relaySession?.accountId === expectedRelayAccountId;
  const savedRelayRow =
    connections !== null && connections.workspacePublicId === workspacePublicId
      ? connections.saved.find((row) => row.kind === "relay" && row.id === environmentId)
      : undefined;
  const hiddenRelay =
    connections !== null &&
    connections.workspacePublicId === workspacePublicId &&
    connections.hidden.has(`relay:${environmentId}`);
  const savedRelayPending =
    hasCloudPublicConfig() &&
    savedRelayRow !== undefined &&
    !hiddenRelay &&
    relayReconcileStatus !== "failed" &&
    !discovery.offline &&
    Option.isNone(discovery.error) &&
    (relayReconcileStatus === "registering" ||
      !relayMatchesWorkspace ||
      !discovery.listed ||
      discovery.environments.has(environmentId));

  const label =
    sandbox?.name ??
    savedRelayRow?.label ??
    (relayMatchesWorkspace ? retained.get(environmentId)?.environment.label : undefined) ??
    null;

  const state = resolveUnavailableAccessState({
    catalogReady,
    cloudWorkspaceLoading,
    label,
    sandboxStatus: sandbox?.status ?? null,
    sandboxConnecting,
    savedRelayPending,
  });

  return (
    <UnavailableAccessView
      state={state}
      candidates={candidates}
      onSelectEnvironment={onSelectEnvironment}
    />
  );
}

function UnavailableAccessView({
  state,
  candidates,
  onSelectEnvironment,
}: {
  readonly state: ReturnType<typeof resolveUnavailableAccessState>;
  readonly candidates: ReadonlyArray<EnvironmentPresentation>;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  return (
    <SettingsPageContainer>
      <SettingsSection title={gt({ context: "settings navigation item" })`Sharing & access`}>
        <SettingsRow
          title={state.title}
          description={state.description}
          control={
            state.status === "unavailable" ? (
              <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
                Open Environments
              </Button>
            ) : undefined
          }
        />
        {state.status === "unavailable" && candidates.length > 0 ? (
          <SettingsRow
            title="View another environment"
            description="Choose a connected environment to view or change its access settings instead."
            control={
              <Select
                value={null}
                onValueChange={(next) => {
                  if (next !== null) onSelectEnvironment(next);
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-auto max-w-64"
                  aria-label="Choose environment"
                >
                  <SelectValue placeholder="Choose environment…" />
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {candidates.map((candidate) => (
                    <SelectItem
                      hideIndicator
                      key={candidate.environmentId}
                      value={candidate.environmentId}
                    >
                      {settingsScopeEnvironmentLabel(candidate, candidates)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const setAccessModeRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-access:set-mode",
  tag: WS_METHODS.fideAccessSetMode,
});

const SWITCHED_TOAST_TITLES: Record<AccessMode, string> = {
  personal: "Switched to Personal",
  shared: "Shared with workspace",
};

/**
 * The owner's Personal / Shared control under Sharing & access. Unsharing asks first, because it
 * disconnects teammates at once; `apply` does the switch and reports its own outcome.
 */
function FideAccessModeSwitcher({
  subject,
  name,
  value,
  summary,
  sharedBlockedReason,
  apply,
}: {
  readonly subject: "sandbox" | "machine";
  readonly name: string;
  readonly value: AccessMode;
  readonly summary: ReactNode;
  /** Set when this environment cannot become Shared; leaving Shared stays possible. */
  readonly sharedBlockedReason: string | null;
  readonly apply: (mode: AccessMode) => Promise<void>;
}) {
  const [pending, setPending] = useState<AccessMode | null>(null);

  const choose = async (mode: AccessMode) => {
    if (pending !== null) return;
    if (mode === "personal") {
      const confirmed = await requestConfirmDialog(
        `Make ${name} Personal?\nTeammates connected to this ${subject} are disconnected right away. It keeps running, and its threads and files stay as they are. Switching back cannot recall credentials previously copied from this ${subject}; rotate exposed secrets if needed.`,
      );
      if (confirmed !== true) return;
    } else if (mode === "shared") {
      const confirmed = await requestConfirmDialog(
        `Make ${name} Shared?\nAll current and future workspace members will be able to connect, and unrestricted agents can reach files and credentials available to this ${subject}'s OS user. ${SHARED_MCP_WARNING} Use team credentials here and keep private accounts on Personal environments.`,
      );
      if (confirmed !== true) return;
    }
    setPending(mode);
    await apply(mode);
    setPending(null);
  };

  return (
    <SettingsRow
      title="Workspace access"
      description={
        pending !== null ? (
          "Switching…"
        ) : (
          <>
            {summary}
            {value === "personal" && sharedBlockedReason !== null
              ? ` ${sharedBlockedReason}`
              : null}
            {value === "shared" ? <span className="mt-1 block">{SHARED_MCP_WARNING}</span> : null}
          </>
        )
      }
      control={
        <FideAccessModeToggle
          value={pending ?? value}
          disabled={pending !== null}
          sharedDisabled={sharedBlockedReason !== null}
          onChange={(mode) => void choose(mode)}
        />
      }
    />
  );
}

function ManageMembersLink() {
  return (
    <Link to="/settings/members" className="underline underline-offset-2 hover:text-foreground">
      Manage members
    </Link>
  );
}

class FideAccessModeSwitchError extends Schema.TaggedError<FideAccessModeSwitchError>()(
  "FideAccessModeSwitchError",
  { message: Schema.String },
) {}

function failureText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.trim() !== "" ? cause.message : fallback;
}

/** Moves the machine's Fide Connect link between its owner and the workspace, keeping its tunnel. */
async function setRelayAccessMode(
  relaySession: ManagedRelaySession,
  environmentId: EnvironmentId,
  accessMode: AccessMode,
): Promise<string | null> {
  const exit = await runtime.runPromiseExit(
    Effect.gen(function* () {
      const relayUrl = resolveCloudPublicConfig().relayUrl;
      if (relayUrl === null) {
        return yield* new FideAccessModeSwitchError({
          message: "Fide Connect is not configured in this app.",
        });
      }
      const bearerToken = yield* relaySession.readClerkToken();
      if (!bearerToken) {
        return yield* new FideAccessModeSwitchError({
          message: "Sign in to Fide again, then try again.",
        });
      }
      return yield* setRelayEnvironmentAccessMode({
        relayUrl,
        bearerToken,
        environmentId,
        accessMode,
      });
    }),
  );
  return Exit.isSuccess(exit)
    ? null
    : failureText(Cause.squash(exit.cause), "Could not reach Fide Connect. Try again.");
}

/**
 * Who can reach a non-sandbox environment over Fide Connect. Its owner (or a workspace owner, for a
 * Shared machine) can switch it between Personal and Shared here; others see who it is shared with.
 * Cloud sandboxes have their own control in `FideSandboxAccessNote`.
 */
export function FideAccessAudienceNote({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  if (!fideCloudAuth) return null;
  return <FideAccessAudienceNoteGate environmentId={environmentId} />;
}

function FideAccessAudienceNoteGate({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const sandbox = useFideCloudSandbox(environmentId);
  const { workspace } = useFideActiveWorkspace();
  const { relayUserId } = useFideAccountId();
  const relaySession = useAtomValue(managedRelaySessionAtom);
  if (sandbox !== undefined || !workspace) return null;
  const expectedAccountId = fideRelayAccountId(relayUserId, workspace.publicId);
  if (!expectedAccountId || !relaySession || relaySession.accountId !== expectedAccountId) {
    return null;
  }
  return (
    <FideAccessAudienceNoteInner
      key={workspace.publicId}
      environmentId={environmentId}
      workspacePublicId={workspace.publicId}
      workspaceName={workspace.name}
      relaySession={relaySession}
    />
  );
}

function FideAccessAudienceNoteInner({
  environmentId,
  workspacePublicId,
  workspaceName,
  relaySession,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspacePublicId: string;
  readonly workspaceName: string;
  readonly relaySession: ManagedRelaySession;
}) {
  const retained = useRetainedRelayEnvironments();
  const environment = retained.get(environmentId)?.environment;
  // Null until the environment's server has told us what it runs.
  const fideServer = useAtomValue(serverEnvironment.configValueAtom(environmentId), (config) =>
    config ? config.environment.capabilities.fideServer === true : null,
  );
  const runSetMode = useAtomCommand(setAccessModeRpcCommand, {
    reportFailure: false,
    reportDefect: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });
  const pruneConnections = useAction(cloudApi.workspaceConnections.pruneNonOwnerConnections);
  const audience = relayAccessAudienceCopy({
    accessMode: environment?.accessMode,
    workspaceName,
  });
  if (environment === undefined || environment.accessMode === undefined || audience === null) {
    return null;
  }
  const accessMode = environment.accessMode;
  const label = environment.label;
  const canSwitch = accessMode === "personal" || environment.canManage === true;

  if (!canSwitch) {
    return (
      <SettingsRow
        title="Workspace access"
        description={
          <>
            {audience.summary} {audience.showMembersLink ? <ManageMembersLink /> : null}
          </>
        }
        control={
          <Badge size="sm" variant="outline">
            {audience.badge}
          </Badge>
        }
      />
    );
  }

  // Fide Connect first, so the link moves before the server drops teammates; then the server, which
  // ends their sessions; then their saved sidebar entries, so their clients stop retrying.
  const apply = async (mode: AccessMode): Promise<void> => {
    const retry = { children: "Retry", onClick: () => void apply(mode) };
    const relayFailure = await setRelayAccessMode(relaySession, environmentId, mode);
    if (relayFailure !== null) {
      toastManager.add({
        type: "error",
        title: `Could not change who can use ${label}`,
        description: relayFailure,
      });
      return;
    }
    const outcome = await runSetMode({ environmentId, input: { accessMode: mode } });
    await refreshRelayEnvironments();
    if (outcome._tag !== "Success") {
      if (isAtomCommandInterrupted(outcome)) return;
      toastManager.add({
        type: "warning",
        title: `${label} is ${ACCESS_MODE_LABELS[mode]} on Fide Connect, but its server has not applied it`,
        description: describeFailure(squashAtomCommandFailure(outcome)),
        actionProps: retry,
      });
      return;
    }
    if (mode === "personal") {
      try {
        await pruneConnections({ workspacePublicId, environmentId });
      } catch (cause) {
        toastManager.add({
          type: "warning",
          title: `Teammates may still see ${label} in their sidebar`,
          description: cloudErrorMessage(cause, "Could not remove their saved connections."),
          actionProps: retry,
        });
        return;
      }
    }
    const revoked = outcome.value.revokedSessions;
    toastManager.add({
      type: "success",
      title: SWITCHED_TOAST_TITLES[mode],
      ...(revoked > 0
        ? {
            description:
              revoked === 1
                ? "1 teammate session was disconnected."
                : `${revoked} teammate sessions were disconnected.`,
          }
        : {}),
    });
  };

  return (
    <FideAccessModeSwitcher
      subject="machine"
      name={label}
      value={accessMode}
      summary={
        <>
          {audience.summary} {audience.showMembersLink ? <ManageMembersLink /> : null}
        </>
      }
      sharedBlockedReason={
        fideServer === false
          ? "Shared access requires the Fide server."
          : fideServer === null
            ? "Connect to this machine to share it."
            : null
      }
      apply={apply}
    />
  );
}

/**
 * Who can use a cloud sandbox, under Sharing & access. Its owner switches it between Personal and
 * Shared here; a teammate only reaches a Shared sandbox, so they see who it is shared with.
 */
export function FideSandboxAccessNote({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  if (!fideCloudAuth) return null;
  return <FideSandboxAccessNoteInner environmentId={environmentId} />;
}

function FideSandboxAccessNoteInner({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const sandbox = useFideCloudSandbox(environmentId);
  const { workspace } = useFideActiveWorkspace();
  const setAccessMode = useAction(cloudApi.environments.setAccessMode);
  if (sandbox === undefined) return null;
  const inWorkspace = workspace ? ` in ${workspace.name}` : "";

  if (!sandbox.isOwner) {
    return (
      <SettingsRow
        title="Workspace access"
        description={
          <>
            Shared with workspace members{inWorkspace}: they reach this sandbox automatically via
            Fide. <ManageMembersLink />
          </>
        }
        control={
          <Badge size="sm" variant="outline">
            Shared
          </Badge>
        }
      />
    );
  }

  const { publicId, name } = sandbox;
  const apply = async (mode: AccessMode): Promise<void> => {
    let result: Awaited<ReturnType<typeof setAccessMode>>;
    try {
      result = await setAccessMode({ publicId, accessMode: mode });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: `Could not change who can use ${name}`,
        description: cloudErrorMessage(cause, "Check your connection and try again."),
      });
      return;
    }
    const failures = [result.relay, result.server].flatMap((step) =>
      step.state === "failed" ? [step.message] : [],
    );
    if (failures.length > 0) {
      toastManager.add({
        type: "warning",
        title: `${name} is ${ACCESS_MODE_LABELS[mode]}, but not everywhere yet`,
        description: failures.join(" "),
        actionProps: { children: "Retry", onClick: () => void apply(mode) },
      });
      return;
    }
    toastManager.add({ type: "success", title: SWITCHED_TOAST_TITLES[mode] });
  };

  return (
    <FideAccessModeSwitcher
      subject="sandbox"
      name={name}
      value={sandbox.accessMode}
      summary={
        sandbox.accessMode === "shared" ? (
          <>
            Workspace members{inWorkspace} reach this sandbox automatically via Fide.{" "}
            <ManageMembersLink />
          </>
        ) : (
          "Only you can see and connect to this sandbox."
        )
      }
      sharedBlockedReason={null}
      apply={apply}
    />
  );
}
