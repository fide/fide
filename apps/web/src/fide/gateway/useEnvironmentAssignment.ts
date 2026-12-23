import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type EnvironmentId,
  type ServerSettings,
} from "@t3tools/contracts";
import { Effect, Schedule } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { useContext } from "react";
import { useManagedPolicy } from "~/state/managedPolicy";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import type { FideWorkspace } from "../workspaceApi";
import { approveGatewayConnection, revokeProjectGrants } from "./gatewayClient";
import { refreshGatewayConnectedClients } from "./gatewayQueries";
import type { GatewayMcpConnection } from "./gatewaySchemas";
import {
  assignmentPatch,
  assignmentStatus,
  finishProjectSignIn,
  isSignInInterrupted,
  readAssignment,
  removeProjectAccess,
  sameAssignment,
  type Assignment as Selection,
} from "./manageProjects.logic";

export type AssignmentDraft = {
  before: Selection;
  selection: Selection;
  confirmed: boolean;
  saved: boolean;
  grantIds?: readonly string[];
  recovering?: boolean;
  error?: string;
};

export function selectionDraft(before: Selection, selection: Selection): AssignmentDraft | null {
  return sameAssignment(before, selection)
    ? null
    : { before, selection, confirmed: false, saved: false };
}

export function useServerStatus(
  name: string,
  environmentId: EnvironmentId | undefined,
  before: Selection | undefined,
  gatewayEnabled: boolean,
) {
  const hasAssignment = before === "all" || !!before?.length;
  const first = before === "all" ? undefined : before?.[0];
  const status = useEnvironmentQuery(
    hasAssignment && environmentId
      ? serverEnvironment.mcpGatewayServers({
          environmentId,
          input: first ? { projectId: first } : {},
        })
      : null,
    useMessages(),
  );
  const server = status.data?.servers.find((server) => server.name === name);
  const signIn = server?.signIn;
  const stateLabel = assignmentStatus(hasAssignment, gatewayEnabled, server, status.isPending);
  return { status, signIn, stateLabel, first };
}

/** Saves one server's projects on one environment and signs it in. Shared by the dialog and the row switch. */
export function useEnvironmentAssignment({
  workspace,
  connection,
  environmentId,
  label,
  name,
  url,
  settings,
  projectOverrides,
  current,
  before,
}: {
  workspace: FideWorkspace;
  connection: GatewayMcpConnection | "full";
  environmentId: EnvironmentId;
  label: string;
  name: string;
  url: string;
  settings: ServerSettings;
  projectOverrides: boolean;
  current: Selection;
  /** What was assigned when the pending change began, or `current` without one. */
  before: Selection;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const canSignIn = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });

  const hasAssignment = before === "all" || before.length > 0;
  const { status, signIn, stateLabel, first } = useServerStatus(
    name,
    environmentId,
    before,
    settings.mcpGatewayEnabled,
  );
  function resolve(draft: AssignmentDraft | undefined, busy: boolean) {
    const selection = draft?.selection ?? current;
    const saved = draft?.saved ?? false;
    const all = selection === "all";
    const projectIds = all ? [] : selection;
    const removing = !all && !projectIds.length;
    const gatewayOff = !settings.mcpGatewayEnabled && !removing;
    const changed = !sameAssignment(before, selection);
    const needsApproval = !removing && (!hasAssignment || signIn === "signed-out" || saved);
    const patch = assignmentPatch(settings, name, url, before, selection);
    const paths = Object.keys(patch.projectSettingsOverrides ?? {}).map(
      (id) => `projectSettingsOverrides.${id}.mcpServers.${name}`,
    );
    if (patch.mcpServers) paths.push(`mcpServers.${name}`);
    if (gatewayOff) paths.push("mcpGatewayEnabled");
    const blocked =
      !canSignIn || !canWrite
        ? "You need permission to manage servers and settings on this environment."
        : !busy && !sameAssignment(before, current)
          ? "Assignments changed elsewhere. Discard your changes and try again."
          : !projectOverrides && patch.projectSettingsOverrides
            ? "This environment only supports All projects."
            : paths.some((path) => isManagedSettingPath(policy, path))
              ? `Managed by ${policy?.organization ?? ""}.`
              : hasAssignment &&
                  !removing &&
                  !saved &&
                  signIn !== "signed-in" &&
                  signIn !== "signed-out" &&
                  !status.isPending
                ? (status.error ?? "Could not check the server on this environment.")
                : undefined;
    const confirmAll = connection === "full" && all && !!draft;
    return {
      before,
      selection,
      hasAssignment,
      saved,
      all,
      projectIds,
      removing,
      gatewayOff,
      changed,
      needsApproval,
      patch,
      blocked,
      confirmAll,
    };
  }
  async function assign(
    draft: AssignmentDraft,
    {
      update,
      signal,
      busy,
    }: { update: (draft: AssignmentDraft) => void; signal: AbortSignal; busy: boolean },
  ) {
    const {
      selection,
      saved,
      projectIds,
      removing,
      gatewayOff,
      changed,
      needsApproval,
      patch,
      blocked,
      confirmAll,
    } = resolve(draft, busy);
    if (blocked) throw new Error(blocked);
    if (confirmAll && !draft.confirmed) throw new Error("Confirm Full access before saving.");
    if (!removing && hasAssignment && !saved && signIn !== "signed-in" && signIn !== "signed-out")
      throw new Error("Checking sign-in. Retry when ready.");
    async function persistSettings() {
      const result = await save({
        environmentId,
        input: { patch: gatewayOff ? { ...patch, mcpGatewayEnabled: true } : patch },
      });
      if (result._tag === "Failure") {
        throw new Error(formatEnvironmentQueryError(result.cause, m));
      }
      return result.value;
    }
    if (removing) {
      return removeProjectAccess({
        name,
        url,
        before,
        saved,
        grantIds: draft.grantIds ?? [],
        current: () => registry.get(serverEnvironment.configValueAtom(environmentId))?.settings,
        signOut: async () => {
          const out = await signOut({
            environmentId,
            input: { server: name, ...(first ? { projectId: first } : {}) },
          });
          if (out._tag === "Failure") throw new Error(formatEnvironmentQueryError(out.cause, m));
        },
        save: persistSettings,
        onSaved: () => update({ ...draft, before: selection, saved: true }),
        revoke: async (grantIds) => {
          await revokeProjectGrants(
            {
              workspace: workspace.publicId,
              environmentId,
              connection: connection === "full" ? null : connection.id,
              grantIds,
            },
            signal,
          ).finally(() => refreshGatewayConnectedClients(workspace.publicId));
        },
      });
    }
    if (!saved && (changed || gatewayOff)) await persistSettings();
    if (!needsApproval) return;
    const pending = { before: selection, selection, confirmed: draft.confirmed, saved: true };
    update(pending);
    const scope = projectIds[0] ? { projectId: projectIds[0] } : {};
    const input = { server: name, ...scope };
    await finishProjectSignIn({
      signal,
      previouslySaved: saved,
      onRecovery: () => update({ ...pending, recovering: true }),
      check: async () => {
        const atom = serverEnvironment.mcpGatewayServers({ environmentId, input: scope });
        const status = await Effect.runPromiseExit(
          Effect.suspend(() => {
            registry.refresh(atom);
            return AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true });
          }).pipe(
            Effect.catchCause((cause) => Effect.fail(cause)),
            Effect.retry({
              times: 2,
              schedule: Schedule.spaced("500 millis"),
              while: isSignInInterrupted,
            }),
            Effect.timeout("12 seconds"),
          ),
          { signal },
        );
        signal.throwIfAborted();
        if (status._tag === "Failure")
          throw new Error("Couldn’t verify sign-in. Retry when the environment is online.");
        const config = registry.get(serverEnvironment.configValueAtom(environmentId));
        const assigned = config && readAssignment(config.settings, name, url);
        if (!assigned || !sameAssignment(assigned, selection))
          throw new Error(
            "Project access changed. Dismiss this message and review the current selection.",
          );
        const server = status.value.servers.find((s) => s.name === name);
        if (
          !server ||
          server.unavailable ||
          (server.signIn !== "signed-in" && server.signIn !== "signed-out")
        )
          throw new Error("Couldn’t verify sign-in. Check the MCP server and retry.");
        return server.signIn;
      },
      authorize: async () => {
        const request = await start({ environmentId, input });
        if (request._tag === "Failure") {
          if (isSignInInterrupted(request.cause)) return "interrupted";
          throw new Error(formatEnvironmentQueryError(request.cause, m));
        }
        signal.throwIfAborted();
        const approval = await approveGatewayConnection({
          workspace: workspace.publicId,
          access: connection === "full" ? { fullAccess: true } : { connection: connection.id },
          authorizationUrl: request.value.authorizationUrl,
          environmentId,
          environmentLabel: label,
        });
        if (typeof approval === "number") {
          throw new Error(
            approval === 401
              ? "Sign in to Fide again before retrying."
              : approval === 400
                ? "Fide didn't recognize this environment's sign-in request."
                : approval === 403
                  ? "Fide couldn't approve this server. Check your workspace access."
                  : "Fide couldn’t complete approval. Try again.",
          );
        }
        const result = await complete({
          environmentId,
          input: { ...input, callbackUrl: approval },
        });
        refreshGatewayConnectedClients(workspace.publicId);
        if (result._tag === "Failure") {
          if (isSignInInterrupted(result.cause)) return "interrupted";
          throw new Error(
            `T3 couldn’t finish signing in. ${formatEnvironmentQueryError(result.cause, m)}`,
          );
        }
        return "complete";
      },
    });
  }
  return { resolve, assign, canSignIn, canWrite, signIn, stateLabel, checking: status.isPending };
}
