import { useEffect, useRef, useState } from "react";
import { FolderIcon } from "lucide-react";
import type { EnvironmentId, ProjectId, ServerSettings } from "@t3tools/contracts";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useStableCallback } from "~/hooks/useStableCallback";
import { ensureLocalApi } from "~/localApi";
import { useEnvironments } from "~/state/environments";
import type { FideWorkspace } from "../workspaceApi";
import type { GatewayConnectedClient, GatewayMcpConnection } from "./gatewaySchemas";
import {
  assignedProjects,
  connectionServerName,
  FULL_ACCESS_NAME,
  inspectAssignment,
  readAssignment,
  removalGrantIds,
  setVisibleProjects,
  type Assignment as Selection,
} from "./manageProjects.logic";
import {
  useEnvironmentAssignment,
  useServerStatus,
  type AssignmentDraft,
} from "./useEnvironmentAssignment";

type Props = {
  workspace: FideWorkspace;
  connection: GatewayMcpConnection | "full";
  gatewayOrigin: string | null;
  originFailed: boolean;
  clients: readonly GatewayConnectedClient[];
  clientsRefreshing: boolean;
};

/** The project a row's switch controls, or null when the scope covers every project. */
export function useSwitchProject() {
  const { environment, scope } = useSettingsScope();
  if (!environment || (scope.kind !== "project" && scope.kind !== "checkout")) return null;
  return {
    environment,
    name: scope.group.displayName,
    ids: scope.members
      .filter((member) => member.environmentId === environment.environmentId)
      .map((member) => member.id),
  };
}

/** All projects shows where a server is used. One project shows a switch for it. */
export function ProjectAccess({ clients, clientsRefreshing, ...props }: Props) {
  const project = useSwitchProject();
  const { environments } = useEnvironments();
  if (!project) return <AssignedProjects {...props} />;
  const { environment, ids } = project;
  if (!props.gatewayOrigin)
    return <span>{props.originFailed ? "Couldn’t check" : "Checking…"}</span>;
  if (environment.connection.phase !== "connected") return <span>Environment not connected</span>;
  const config = environment.serverConfig;
  if (!config) return <span>Checking…</span>;
  if (!ids.length) return <span>Not on this environment</span>;
  const url = props.gatewayOrigin + "/mcp";
  const name = connectionServerName(
    props.workspace.publicId,
    props.connection === "full" ? null : props.connection.id,
  );
  const current = inspectAssignment(config.settings, name, url);
  if (current === null) return <span>Custom settings</span>;
  if (current === "disabled") return <span>Off · Enable it below</span>;
  if (current === "all")
    return (
      <OnForAll
        name={name}
        environmentId={environment.environmentId}
        gatewayEnabled={config.settings.mcpGatewayEnabled}
      />
    );
  return (
    <ProjectSwitch
      key={JSON.stringify([environment.environmentId, ids])}
      workspace={props.workspace}
      connection={props.connection}
      clients={clients}
      clientsRefreshing={clientsRefreshing}
      environmentId={environment.environmentId}
      label={settingsScopeEnvironmentLabel(environment, environments)}
      projectName={project.name}
      ids={ids}
      name={name}
      url={url}
      settings={config.settings}
      projectOverrides={config.environment.capabilities.projectSettingsOverrides === true}
      current={current}
    />
  );
}

/** Rows stay quiet when all is well, so a second line always means something to fix. */
export function statusProblem(stateLabel: string) {
  if (stateLabel === "Signed in" || stateLabel === "Checking…") return null;
  return stateLabel === "Signed out" ? "Sign in needed" : stateLabel;
}

export function OnForAll({
  name,
  environmentId,
  gatewayEnabled,
}: {
  name: string;
  environmentId: EnvironmentId;
  gatewayEnabled: boolean;
}) {
  const problem = statusProblem(
    useServerStatus(name, environmentId, "all", gatewayEnabled).stateLabel,
  );
  return (
    <span className="flex flex-col gap-1">
      <span>On for all projects</span>
      {problem && <span className="text-warning-foreground">{problem}</span>}
    </span>
  );
}

export function ProjectSwitch({
  clients,
  clientsRefreshing,
  projectName,
  ids,
  onBusyChange,
  ...target
}: {
  workspace: FideWorkspace;
  connection: GatewayMcpConnection | "full";
  clients: readonly GatewayConnectedClient[];
  /** Turning off revokes the listed sign-ins, so wait for a list that includes the newest one. */
  clientsRefreshing: boolean;
  environmentId: EnvironmentId;
  label: string;
  projectName: string;
  ids: readonly ProjectId[];
  name: string;
  url: string;
  settings: ServerSettings;
  projectOverrides: boolean;
  current: Exclude<Selection, "all">;
  /** Unmounting mid-change cancels it, so a dialog can hold its own actions until it ends. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const { connection, current, environmentId, label } = target;
  const [draft, setDraft] = useState<AssignmentDraft>();
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop waiting for sign-in when the row or its project goes away
  useEffect(() => () => active.current?.abort(), []);
  const { resolve, assign, signIn, stateLabel, checking } = useEnvironmentAssignment({
    ...target,
    before: draft?.before ?? current,
  });
  const serverName = connection === "full" ? FULL_ACCESS_NAME : connection.name;
  const on = ids.every((id) => current.includes(id));
  const partly = !on && ids.some((id) => current.includes(id));
  const change = (enabled: boolean): AssignmentDraft => ({
    before: current,
    selection: setVisibleProjects(current, ids, new Set(current), enabled),
    confirmed: false,
    saved: false,
  });
  const run = useStableCallback(async (next: AssignmentDraft) => {
    const controller = new AbortController();
    active.current = controller;
    setDraft(next);
    setBusy(true);
    onBusyChange?.(true);
    let error: string | undefined;
    let latest = next;
    try {
      await assign(next, {
        signal: controller.signal,
        busy: false,
        update: (value) => {
          latest = value;
          setDraft(value);
        },
      });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "Could not save changes. Try again.";
    }
    onBusyChange?.(false);
    if (controller.signal.aborted) return;
    active.current = null;
    setBusy(false);
    setDraft(error ? { ...latest, recovering: false, error } : undefined);
  });
  // Settings can change while a confirmation is open, so build the change from the latest render.
  const apply = useStableCallback((enabled: boolean) => {
    const next = change(enabled);
    if (!next.selection.length)
      next.grantIds = removalGrantIds(
        clients,
        environmentId,
        connection === "full" ? null : connection.id,
      );
    return run(next);
  });
  const toggle = async (enabled: boolean) => {
    const warnings = [
      enabled && connection === "full"
        ? `Give agents in ${projectName} Full access? They can use every app you can use, including apps you add later.`
        : "",
      resolve(change(enabled), false).gatewayOff
        ? `This also turns on T3’s MCP gateway for all projects on ${label}.`
        : "",
    ].filter(Boolean);
    if (
      warnings.length &&
      !(await ensureLocalApi().dialogs.confirm(warnings.join("\n"), { initialFocus: "cancel" }))
    )
      return;
    await apply(enabled);
  };
  const blocked = resolve(change(!on), false).blocked;
  const enabling = draft
    ? draft.selection.length > 0 && draft.selection.length >= draft.before.length
    : false;
  const needsSignIn = on && !draft && signIn === "signed-out";
  const problem = on && !draft ? statusProblem(stateLabel) : null;
  const reason = blocked && !busy && !draft ? blocked : null;
  const control = (
    <Switch
      aria-label={`Use ${serverName} in ${projectName}`}
      checked={busy ? !enabling : on}
      disabled={
        busy ||
        clientsRefreshing ||
        Boolean(draft?.saved) ||
        Boolean(blocked) ||
        (checking && !signIn)
      }
      onCheckedChange={(enabled) => void toggle(enabled)}
    />
  );
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <span className="flex items-center gap-2">
        {reason ? (
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>{control}</TooltipTrigger>
            <TooltipPopup className="max-w-xs">{reason}</TooltipPopup>
          </Tooltip>
        ) : (
          control
        )}
        <span role="status">
          {busy
            ? enabling
              ? "Connecting…"
              : "Turning off…"
            : partly
              ? "On for some checkouts"
              : null}
        </span>
      </span>
      {problem && <span className="text-warning-foreground">{problem}</span>}
      {needsSignIn && (
        <Button
          size="xs"
          variant="outline"
          disabled={busy || Boolean(resolve(undefined, false).blocked)}
          onClick={() =>
            void run({ before: current, selection: current, confirmed: false, saved: false })
          }
        >
          Sign in
        </Button>
      )}
      {draft?.error && !busy && (
        <>
          <span role="alert" className="text-destructive wrap-anywhere">
            {draft.saved && (enabling ? "Saved, but not signed in. " : "Turned off. ")}
            {draft.error}
          </span>
          <span className="flex gap-1">
            {draft.saved && (
              <Button size="xs" variant="outline" onClick={() => void run(draft)}>
                Try again
              </Button>
            )}
            <Button size="xs" variant="ghost-muted" onClick={() => setDraft(undefined)}>
              Dismiss
            </Button>
          </span>
        </>
      )}
    </span>
  );
}

function AssignedProjects(props: Omit<Props, "clients" | "clientsRefreshing">) {
  const name = connectionServerName(
    props.workspace.publicId,
    props.connection === "full" ? null : props.connection.id,
  );
  const { environments } = useEnvironments();
  const { groups, environment } = useSettingsScope();
  const active = environments.flatMap((env) => {
    if (!props.gatewayOrigin || env.connection.phase !== "connected" || !env.serverConfig)
      return [];
    const selection = readAssignment(env.serverConfig.settings, name, props.gatewayOrigin + "/mcp");
    if (!selection || (selection !== "all" && !selection.length)) return [];
    return [
      {
        selection,
        env,
        environmentId: env.environmentId,
        label: settingsScopeEnvironmentLabel(env, environments),
      },
    ];
  });
  const here = active.find(({ env }) => env.environmentId === environment?.environmentId);
  const { stateLabel } = useServerStatus(
    name,
    here?.env.environmentId,
    here?.selection,
    here?.env.serverConfig?.settings.mcpGatewayEnabled === true,
  );
  const [shown, ...more] = assignedProjects(
    active,
    groups,
    (environmentId) => environmentId === environment?.environmentId,
  );
  if (!shown) {
    if (!props.gatewayOrigin)
      return <span>{props.originFailed ? "Couldn’t check" : "Checking…"}</span>;
    const loading = environments.some(
      ({ connection, serverConfig }) =>
        connection.phase === "connecting" || (connection.phase === "connected" && !serverConfig),
    );
    if (loading) return <span>Checking…</span>;
    return <span>Not assigned</span>;
  }
  const elsewhere = Boolean(environment && !here);
  const problem = here ? statusProblem(stateLabel) : null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground" />}
      >
        <span className={cn("flex min-w-0 items-center gap-1", elsewhere && "opacity-50")}>
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md border px-1.5 py-0.5">
            {shown.project ? (
              <ProjectFavicon project={shown.project} className="size-3.5 shrink-0" />
            ) : (
              <FolderIcon aria-hidden className="size-3.5 shrink-0" />
            )}
            <span className="truncate">{shown.name}</span>
          </span>
          {more.length > 0 && (
            <span className="shrink-0 rounded-md border px-1.5 py-0.5 tabular-nums">
              +{more.length}
            </span>
          )}
        </span>
        {problem && <span className="text-warning-foreground">{problem}</span>}
      </TooltipTrigger>
      <TooltipPopup className="max-w-xs">
        {elsewhere && <div>Not assigned on the selected environment</div>}
        {[shown, ...more].slice(0, 10).map((entry) => (
          <div key={entry.key} className="wrap-anywhere">
            {entry.name} · {entry.environments.join(", ")}
          </div>
        ))}
        {more.length > 9 && <div>+{more.length - 9} more</div>}
      </TooltipPopup>
    </Tooltip>
  );
}
