import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { hasRelayRoute } from "@t3tools/client-runtime/connection";
import { findErrorTraceId, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  RelayClientEnvironmentAccessMode,
  RelayClientEnvironmentRecord,
} from "@t3tools/contracts/relay";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { EllipsisIcon, ShieldCheckIcon, UnlinkIcon } from "lucide-react";
import { useContext, useRef, useState } from "react";

import {
  deregisterManagedRelayEnvironmentCommand,
  refreshManagedTunnelUsage,
} from "~/cloud/managedRelayState";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { relayFailureReason } from "~/cloud/relayFailureReason";
import { environmentCatalog } from "~/connection/catalog";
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
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import {
  type EnvironmentPresentation,
  useRelayEnvironmentDiscovery,
  useRetainedRelayEnvironments,
} from "~/state/environments";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { useAtomCommand } from "~/state/use-atom-command";
import { workspaceConnections } from "./cloudConnectionState";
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

function useUnlinkFideRelayEnvironment() {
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
      relayFailureReason(cause) ??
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

/**
 * Shows who can reach a non-sandbox environment over Fide Connect and which workspace owns the link.
 * Cloud sandboxes explain workspace access in `FideSandboxAccessNote` instead so they don't duplicate it.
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
  if (!expectedAccountId || relaySession?.accountId !== expectedAccountId) return null;
  return (
    <FideAccessAudienceNoteInner
      key={workspace.publicId}
      environmentId={environmentId}
      workspaceName={workspace.name}
    />
  );
}

function FideAccessAudienceNoteInner({
  environmentId,
  workspaceName,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspaceName: string;
}) {
  const retained = useRetainedRelayEnvironments();
  const audience = relayAccessAudienceCopy({
    accessMode: retained.get(environmentId)?.environment.accessMode,
    workspaceName,
  });
  if (audience === null) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Badge size="sm" variant="outline">
        {audience.badge}
      </Badge>
      <span>{audience.summary}</span>
      {audience.showMembersLink ? (
        <Link to="/settings/members" className="underline underline-offset-2 hover:text-foreground">
          Manage members
        </Link>
      ) : null}
    </div>
  );
}

/** Explains workspace-managed sandbox access when a cloud sandbox is selected in Sharing & access. */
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
  if (sandbox === undefined) return null;

  return (
    <div className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
      Shared with workspace members{workspace ? ` in ${workspace.name}` : ""}: they reach this
      sandbox automatically via Fide (
      <Link to="/settings/members" className="underline underline-offset-2 hover:text-foreground">
        Manage members
      </Link>
      ). Use Authorized clients below for pairing codes or external tools.
    </div>
  );
}
