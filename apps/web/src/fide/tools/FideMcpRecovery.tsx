import { agentMcpExclusions } from "./toolsSettings.logic";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { writeAgentMcpServerOff } from "@t3tools/client-runtime/state/server";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { isAgentMcpServerOff, isT3McpServer } from "@t3tools/shared/agentTools";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { McpSessionSignIn } from "~/components/chat/McpSignInAction";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { readThreadShell } from "~/state/entities";
import { useManagedPolicy } from "~/state/managedPolicy";
import { mcpFailuresByEnvironmentAtom } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

type Target = { environmentId: EnvironmentId; projectId: ProjectId | null };
export function useMcpFailures(targets: readonly Target[]) {
  return useAtomValue(mcpFailuresByEnvironmentAtom).flatMap((entry) =>
    entry.failures.filter((f) =>
      targets.some(
        (t) =>
          t.environmentId === entry.environmentId &&
          (t.projectId === null || f.projectId === null || f.projectId === t.projectId),
      ),
    ),
  );
}

export function FideSessionSwitch({
  environmentId,
  name,
  restore = false,
}: {
  environmentId: EnvironmentId;
  name: string;
  restore?: boolean;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const policy = useManagedPolicy(environmentId);
  const writable = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [busy, setBusy] = useState(false);
  const settings = config?.settings;
  if (!settings || isT3McpServer(settings, name)) return null;
  const off = isAgentMcpServerOff(settings, name);
  if (!off && restore) return null;
  const change = async (enabled: boolean) => {
    setBusy(true);
    const saving = config.environment.capabilities.agentMcpServerUpdates
      ? update({
          environmentId,
          input: { patch: { setAgentMcpServerOff: { name, off: !enabled } } },
        })
      : writeAgentMcpServerOff(
          environmentId,
          settings.disabledAgentMcpServers,
          { server: name, off: !enabled },
          (disabledAgentMcpServers) =>
            update({ environmentId, input: { patch: { disabledAgentMcpServers } } }),
        );
    await saving.finally(() => setBusy(false));
  };
  return (
    <Switch
      checked={!off}
      disabled={!writable || busy || isManagedSettingPath(policy, "disabledAgentMcpServers")}
      aria-label={`Use ${name} in supported Fide sessions across this environment`}
      onCheckedChange={(enabled) => void change(enabled)}
    />
  );
}

export function FideMcpRecovery({
  environmentId,
  projectId,
  label,
  stock,
  onInspect,
}: { stock: boolean; label: string; onInspect: (name: string) => void } & Target) {
  const { groups } = useSettingsScope();
  const failures = useMcpFailures([{ environmentId, projectId }]);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const manage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const excluded = settings ? agentMcpExclusions(settings) : [];
  return (
    <>
      {failures.length > 0 && (
        <SettingsSection title="Needs attention" description={label}>
          {failures.map(
            ({ name, definedBy, instanceId, provider, signIn, canDisable, projectId: source }) => {
              const checkout =
                source &&
                groups
                  .flatMap((group) => group.memberProjects)
                  .find((member) => member.environmentId === environmentId && member.id === source);
              const ref = signIn && scopeThreadRef(environmentId, signIn.threadId);
              return (
                <SettingsRow
                  key={JSON.stringify([instanceId, name, definedBy, source])}
                  title={manage ? name : "MCP server needs attention"}
                  description={
                    manage ? (
                      <>
                        {provider} {signIn ? "needs a sign-in" : "failed to start"} ·{" "}
                        {source
                          ? (checkout?.workspaceRoot ?? source)
                          : definedBy === "agent"
                            ? "Agent configuration"
                            : "Environment"}{" "}
                        {definedBy !== "agent" && source !== projectId && (
                          <span>
                            {source
                              ? "Select this project to manage the server."
                              : "Select All projects to manage the server."}{" "}
                          </span>
                        )}
                        {ref && (
                          <Link
                            className="underline"
                            to="/$environmentId/$threadId"
                            params={buildThreadRouteParams(
                              resolveThreadOpenRoute(ref, readThreadShell(ref), false),
                            )}
                          >
                            Open thread
                          </Link>
                        )}
                      </>
                    ) : (
                      "Managing this server requires provider management access."
                    )
                  }
                  control={
                    manage ? (
                      <div className="flex items-center gap-2">
                        {signIn && (
                          <McpSessionSignIn
                            environmentId={environmentId}
                            target={signIn}
                            server={name}
                          />
                        )}
                        {definedBy === "agent" && canDisable && (
                          <FideSessionSwitch environmentId={environmentId} name={name} />
                        )}
                        {definedBy !== "agent" && source === projectId && (
                          <Button size="xs" variant="outline" onClick={() => onInspect(name)}>
                            Manage
                          </Button>
                        )}
                      </div>
                    ) : undefined
                  }
                />
              );
            },
          )}
        </SettingsSection>
      )}
      {(!stock || !manage) && excluded.length > 0 && (
        <SettingsSection
          title="Turned off in Fide sessions"
          description="Turn a name back on for supported agents across this environment. Provider files stay unchanged."
        >
          {excluded.map((name) => (
            <SettingsRow
              key={name}
              title={name}
              control={<FideSessionSwitch environmentId={environmentId} name={name} restore />}
            />
          ))}
        </SettingsSection>
      )}
    </>
  );
}
