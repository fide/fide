import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProjectId,
  type ServerSettings,
  isManagedSettingPath,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { FolderCogIcon, FolderIcon, LayersIcon } from "lucide-react";
import { useState } from "react";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { foldSearchText } from "@t3tools/shared/path";
import {
  EnvironmentScopeMenu,
  ScopeOptionLabel,
} from "~/components/settings/SettingsScopeSentence";
import {
  countProjectDisplayNames,
  projectScopeMenuGroups,
} from "~/components/settings/settingsScopeAxis";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { useEnvironments } from "~/state/environments";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useManagedPolicy } from "~/state/managedPolicy";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import type { FideWorkspace } from "../workspaceApi";
import {
  assignmentPatch,
  connectionServerName,
  readAssignment,
  sameAssignment,
  type Assignment as Selection,
} from "./manageProjects.logic";
import { toastManager } from "~/components/ui/toast";
import { refreshGatewayConnectedClients } from "./gatewayQueries";
import { approveGatewayConnection } from "./gatewayClient";
import type { GatewayMcpConnection } from "./gatewaySchemas";

interface Assignment {
  readonly workspace: FideWorkspace;
  readonly connection: GatewayMcpConnection;
  readonly gatewayOrigin: string | null;
}

export function ManageProjects(props: Assignment) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
    >
      <Button
        size="sm"
        variant="outline"
        disabled={!props.gatewayOrigin}
        onClick={() => setOpen(true)}
      >
        <FolderCogIcon className="size-3.5" aria-hidden />
        Manage projects
      </Button>
      {open && props.gatewayOrigin && (
        <AssignmentDialog
          {...props}
          busy={busy}
          setBusy={setBusy}
          url={props.gatewayOrigin + "/mcp"}
          close={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}

type DialogProps = Assignment & {
  busy: boolean;
  setBusy: (value: boolean) => void;
  url: string;
  close: () => void;
};

function AssignmentDialog(props: DialogProps) {
  const { environment, scope, groups } = useSettingsScope();
  const { environments } = useEnvironments();
  const [id, setId] = useState<string | undefined>(environment?.environmentId);
  const selected = environments.find((item) => item.environmentId === id);
  const config = selected?.connection.phase === "connected" ? selected.serverConfig : null;
  const name = connectionServerName(props.workspace.publicId, props.connection.id);
  const current = config ? readAssignment(config.settings, name, props.url) : null;
  const [locked, setLocked] = useState(false);
  return (
    <DialogPopup showCloseButton={!props.busy} className="max-w-lg">
      <DialogHeader>
        <DialogTitle>Manage projects</DialogTitle>
        <DialogDescription>{`Choose where agents can use ${props.connection.name} from ${props.workspace.name}.`}</DialogDescription>
        <div
          className="flex items-center justify-between gap-2 pt-3 text-sm"
          inert={locked || props.busy}
        >
          <span className="font-medium">Environment</span>
          <EnvironmentScopeMenu
            singleEnvironment
            groups={groups}
            environments={environments}
            value={{ machine: id }}
            onChange={(next) => setId(next.machine)}
          />
        </div>
      </DialogHeader>
      {selected && config && current !== null ? (
        <GrantForm
          {...props}
          key={selected.environmentId}
          name={name}
          current={current}
          setLocked={setLocked}
          environmentId={selected.environmentId}
          settings={config.settings}
          initialIds={
            scope.kind === "project" || scope.kind === "checkout"
              ? scope.members
                  .filter((member) => member.environmentId === selected.environmentId)
                  .map((member) => member.id)
              : []
          }
          projectOverrides={config.environment.capabilities.projectSettingsOverrides === true}
        />
      ) : (
        <DialogPanel>
          <p role="status">
            {config
              ? "This server has custom settings. Manage it under MCP servers."
              : "Choose a connected environment."}
          </p>
        </DialogPanel>
      )}
    </DialogPopup>
  );
}

function GrantForm({
  busy,
  setBusy,
  workspace,
  connection,
  environmentId,
  current,
  initialIds,
  name,
  setLocked,
  settings,
  projectOverrides,
  url,
  close,
}: DialogProps & {
  environmentId: EnvironmentId;
  current: Selection;
  initialIds: readonly ProjectId[];
  name: string;
  setLocked: (value: boolean) => void;
  settings: ServerSettings;
  projectOverrides: boolean;
}) {
  const m = useMessages();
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
  const { groups } = useSettingsScope();
  const [before] = useState(current);
  const hasAssignment = before === "all" || before.length > 0;
  const [selection, setSelection] = useState<Selection>(
    hasAssignment || !projectOverrides ? before : initialIds,
  );
  const [filter, setFilter] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = selection === "all";
  const projectIds = all ? [] : selection;
  const removing = !all && !projectIds.length;
  const gatewayOff = !settings.mcpGatewayEnabled && !removing;
  const changed = !sameAssignment(before, selection);
  const first = before === "all" ? undefined : before[0];
  const status = useEnvironmentQuery(
    hasAssignment
      ? serverEnvironment.mcpGatewayServers({
          environmentId,
          input: first ? { projectId: first } : {},
        })
      : null,
    m,
  );
  const signIn = status.data?.servers.find((server) => server.name === name)?.signIn;
  const needsApproval = !removing && (!hasAssignment || signIn === "signed-out" || saved);
  const localGroups = projectScopeMenuGroups(groups, { machine: environmentId });
  const counts = countProjectDisplayNames(localGroups);
  const projects = localGroups.flatMap((group) => {
    const members = group.memberProjects.filter((member) => member.environmentId === environmentId);
    const ambiguous = members.length > 1 || (counts.get(group.displayName) ?? 0) > 1;
    return members.map((member) => ({
      id: member.id,
      label: group.displayName,
      path: member.workspaceRoot,
      secondary: [member.archivedAt ? "Archived" : "", ambiguous ? member.workspaceRoot : ""]
        .filter(Boolean)
        .join(" · "),
      icon: (
        <ProjectFavicon
          project={member}
          className="size-3.5 shrink-0"
          defer={localGroups.length > 6}
        />
      ),
    }));
  });
  if (before !== "all")
    for (const id of before)
      if (!projects.some((project) => project.id === id))
        projects.push({
          id,
          label: id,
          path: "",
          secondary: "",
          icon: <FolderIcon className="size-3.5" aria-hidden />,
        });
  const query = foldSearchText(filter.trim());
  const visible = projects.filter((project) =>
    foldSearchText(project.label + " " + project.path).includes(query),
  );
  const patch = assignmentPatch(settings, name, url, before, selection);
  const paths = Object.keys(patch.projectSettingsOverrides ?? {}).map(
    (id) => `projectSettingsOverrides.${id}.mcpServers.${name}`,
  );
  if (patch.mcpServers) paths.push(`mcpServers.${name}`);
  if (gatewayOff) paths.push("mcpGatewayEnabled");
  const blocked =
    !canSignIn || !canWrite
      ? "You need permission to manage servers and settings on this environment."
      : !saved && !sameAssignment(before, current)
        ? "Assignments changed. Reopen this dialog to see the latest projects."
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
              ? (status.error ?? "Could not check the connection on this environment.")
              : undefined;
  const disabled =
    busy ||
    !!blocked ||
    (!changed && !needsApproval && !gatewayOff) ||
    (!removing && hasAssignment && !saved && signIn !== "signed-in" && signIn !== "signed-out");
  async function submit() {
    if (disabled) return;
    setBusy(true);
    setError(null);
    await assign().finally(() => setBusy(false));
  }
  async function assign() {
    if (!saved && removing) {
      const out = await signOut({
        environmentId,
        input: { server: name, ...(first ? { projectId: first } : {}) },
      });
      if (out._tag === "Failure") {
        setError(formatEnvironmentQueryError(out.cause, m));
        return;
      }
    }
    if (!saved && (changed || gatewayOff)) {
      const result = await save({
        environmentId,
        input: { patch: gatewayOff ? { ...patch, mcpGatewayEnabled: true } : patch },
      });
      if (result._tag === "Failure") {
        setError(formatEnvironmentQueryError(result.cause, m));
        return;
      }
    }
    if (!needsApproval) {
      toastManager.add({ type: "success", title: "Projects updated" });
      close();
      return;
    }
    setSaved(true);
    setLocked(true);
    const input = { server: name, ...(projectIds[0] ? { projectId: projectIds[0] } : {}) };
    const request = await start({ environmentId, input });
    if (request._tag === "Failure") {
      setError(formatEnvironmentQueryError(request.cause, m));
      return;
    }
    const approval = await approveGatewayConnection(
      workspace.publicId,
      connection.id,
      request.value.authorizationUrl,
    );
    if (typeof approval === "number") {
      setError(
        approval === 401
          ? "Sign in to Fide again before retrying."
          : approval === 400
            ? "Fide didn't recognize this environment's sign-in request."
            : approval === 403
              ? "Fide couldn't approve this connection. Check your workspace access."
              : "Could not complete approval through the Fide gateway. Try again.",
      );
      return;
    }
    const result = await complete({ environmentId, input: { ...input, callbackUrl: approval } });
    refreshGatewayConnectedClients(workspace.publicId);
    if (result._tag === "Failure") {
      setError(
        `Fide approved access but T3 could not finish. Check Connected clients before retrying. ${formatEnvironmentQueryError(result.cause, m)}`,
      );
      return;
    }
    toastManager.add({ type: "success", title: `Connected ${connection.name}` });
    close();
  }
  return (
    <>
      <DialogPanel>
        <div className="grid gap-4 text-sm">
          <div className="grid gap-2" inert={busy || saved}>
            <span className="font-medium">Projects</span>
            {projectOverrides && (
              <Input
                type="search"
                placeholder="Search projects…"
                aria-label="Search projects"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            )}
            <div className="rounded-lg border border-border">
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-accent/50">
                <Checkbox
                  checked={all}
                  onCheckedChange={(checked) => setSelection(checked ? "all" : [])}
                />
                <ScopeOptionLabel
                  pinShortcutLabel={null}
                  option={{
                    value: "all",
                    label: "All projects",
                    secondary: "Includes future projects on this environment.",
                    icon: <LayersIcon className="size-3.5" aria-hidden />,
                  }}
                />
              </label>
              {projectOverrides && (
                <div className="max-h-56 overflow-y-auto border-t border-border py-1">
                  {visible.map(({ id, label, secondary, icon }) => (
                    <label
                      key={id}
                      className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent/50"
                    >
                      <Checkbox
                        checked={all || projectIds.includes(id)}
                        onCheckedChange={(checked) =>
                          setSelection(
                            all
                              ? projects
                                  .filter((project) => project.id !== id)
                                  .map((project) => project.id)
                              : checked
                                ? [...projectIds, id]
                                : projectIds.filter((value) => value !== id),
                          )
                        }
                      />
                      <ScopeOptionLabel
                        pinShortcutLabel={null}
                        option={{ value: id, label, secondary, icon }}
                      />
                    </label>
                  ))}
                  {!visible.length && (
                    <p className="px-3 py-3 text-muted-foreground">
                      {query ? "No matching projects" : "No projects on this environment"}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
          {hasAssignment && removing && (
            <p>
              This signs the environment out of this connection. You can revoke the grant in
              Connected clients.
            </p>
          )}
          {gatewayOff && (
            <p>This also turns on T3's MCP gateway for all projects on this environment.</p>
          )}
          {blocked && <p role="status">{blocked}</p>}
          {error && (
            <div role="alert" className="text-destructive">
              {saved && <p>The server was saved. Retry here or remove it under MCP servers.</p>}
              <p>{error}</p>
            </div>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={busy} />}>Cancel</DialogClose>
        <Button disabled={disabled} onClick={() => void submit()}>
          {busy
            ? "Saving…"
            : saved
              ? "Retry"
              : hasAssignment && removing
                ? "Remove access"
                : gatewayOff
                  ? "Enable gateway and save"
                  : hasAssignment
                    ? changed || !needsApproval
                      ? "Save changes"
                      : "Reconnect"
                    : all
                      ? "Add to all projects"
                      : projectIds.length > 1
                        ? `Add to ${projectIds.length} projects`
                        : "Add to project"}
        </Button>
      </DialogFooter>
    </>
  );
}
