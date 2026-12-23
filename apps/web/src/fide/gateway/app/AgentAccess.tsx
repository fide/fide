import type { EnvironmentId, ProjectId, ServerConfig } from "@t3tools/contracts";
import { useState } from "react";
import type { FideWorkspace } from "../../workspaceApi";
import type { GatewayConnectedClient, GatewayMcpConnection, GatewayApp } from "../gatewaySchemas";
import { connectionServerName, FULL_ACCESS_NAME, inspectAssignment } from "../manageProjects.logic";
import { OnForAll, ProjectSwitch, statusProblem } from "../ProjectAccess";
import { useServerStatus } from "../useEnvironmentAssignment";
import { findFideAppServer } from "./fideAppServer";

type Props = {
  workspace: FideWorkspace;
  gatewayOrigin: string;
  clients: readonly GatewayConnectedClient[];
  clientsRefreshing: boolean;
  connections: readonly GatewayMcpConnection[];
  apps: readonly GatewayApp[];
  environmentId: EnvironmentId;
  environmentLabel: string;
  config: Pick<ServerConfig, "environment" | "settings">;
  projectId: ProjectId;
  projectName: string;
  onBusyChange: (busy: boolean) => void;
};

/** Whether agents in one project can create apps, with a Full access switch when they can't. */
export function AgentAccess(props: Props) {
  const { workspace, config, projectId, environmentId } = props;
  const url = props.gatewayOrigin + "/mcp";
  const name = connectionServerName(workspace.publicId, null);
  const current = inspectAssignment(config.settings, name, url);
  // Decided once. Swapping out the switch while it is turning off would cancel the change.
  const [covering] = useState(() =>
    current === "all" || (Array.isArray(current) && current.includes(projectId))
      ? null
      : findFideAppServer({
          workspacePublicId: workspace.publicId,
          url,
          settings: config.settings,
          projectId,
          connections: props.connections,
          apps: props.apps,
        }),
  );
  if (covering)
    return (
      <Covered
        {...covering}
        environmentId={environmentId}
        gatewayEnabled={config.settings.mcpGatewayEnabled}
      />
    );
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3 text-sm">
      <div className="min-w-0 flex-1 basis-64">
        <p className="font-medium">{FULL_ACCESS_NAME}</p>
        <p className="text-xs text-muted-foreground">
          Agents in this project need it to create and deploy apps. It also lets them use every app
          you can. You can turn it off once the app is built.
        </p>
      </div>
      <div className="max-w-64 text-xs text-muted-foreground">
        {current === null ? (
          "Custom settings. Review it under MCP servers."
        ) : current === "disabled" ? (
          "Turned off. Enable it under MCP servers."
        ) : current === "all" ? (
          <OnForAll
            name={name}
            environmentId={environmentId}
            gatewayEnabled={config.settings.mcpGatewayEnabled}
          />
        ) : (
          <ProjectSwitch
            workspace={workspace}
            connection="full"
            clients={props.clients}
            clientsRefreshing={props.clientsRefreshing}
            environmentId={environmentId}
            label={props.environmentLabel}
            projectName={props.projectName}
            ids={[projectId]}
            name={name}
            url={url}
            settings={config.settings}
            projectOverrides={config.environment.capabilities.projectSettingsOverrides === true}
            current={current}
            onBusyChange={props.onBusyChange}
          />
        )}
      </div>
    </div>
  );
}

function Covered({
  name,
  label,
  assigned,
  environmentId,
  gatewayEnabled,
}: NonNullable<ReturnType<typeof findFideAppServer>> & {
  environmentId: EnvironmentId;
  gatewayEnabled: boolean;
}) {
  const problem = statusProblem(
    useServerStatus(name, environmentId, assigned, gatewayEnabled).stateLabel,
  );
  return problem ? (
    <p role="status" className="text-sm text-warning-foreground">
      Agents here create apps through {label}, but it isn’t ready: {problem}. Review it under MCP
      servers.
    </p>
  ) : (
    <p className="text-sm text-muted-foreground">Agents here can create apps through {label}.</p>
  );
}
