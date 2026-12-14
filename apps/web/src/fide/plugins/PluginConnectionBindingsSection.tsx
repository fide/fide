import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  FideConnectionDriftStatus,
  FideManagedConnection,
  FidePluginConnectionBinding,
  FidePluginConnectionDependency,
  FidePluginEntry,
  ProjectId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { BotIcon, Link2Icon, RefreshCwIcon, UnlinkIcon } from "lucide-react";
import { useContext, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useAtomCommand } from "~/state/use-atom-command";

import { buildRepairConnectionDriftPrompt } from "./askAgentPrompts";
import {
  bindPluginConnectionCommand,
  checkConnectionDriftCommand,
  failureMessage,
  pluginCommandOptions,
  pluginConnectionsList,
  pluginList,
  unbindPluginConnectionCommand,
} from "./pluginCommands";
import { useAskAgent } from "./useAskAgent";

export function formatConnectionIdentity(connection: FideManagedConnection): string {
  const owner =
    connection.ownerKind === "standalone"
      ? "Standalone"
      : `Plugin: ${connection.ownerPlugin ?? "unknown"}`;
  const account = connection.accountLabel ?? "Account unknown";
  const shortId = connection.id.slice(0, 12);
  return `${connection.serverName} (${owner} · ${account} · ${shortId})`;
}

export function describeConnectionImpact(
  connectionId: string,
  bindings: ReadonlyArray<FidePluginConnectionBinding>,
): ReadonlyArray<string> {
  return bindings
    .filter((binding) => binding.connectionId === connectionId)
    .map((binding) => {
      const consumers = [
        ...binding.views.map((view) => `view "${view}"`),
        ...binding.hooks.map((hook) => `hook ${hook}`),
      ];
      return `${binding.plugin}/${binding.dependencyId} (${consumers.length > 0 ? consumers.join(", ") : "project binding"})`;
    });
}

export function PluginConnectionBindingsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: FidePluginEntry;
  readonly dependencies: ReadonlyArray<FidePluginConnectionDependency>;
  readonly projectId: ProjectId | null;
}) {
  const { environmentId, entry, dependencies, projectId } = props;
  const registry = useContext(RegistryContext);
  const askAgent = useAskAgent();
  const listAtom = pluginConnectionsList({ environmentId, input: {} });
  const listResult = useAtomValue(listAtom);
  const bind = useAtomCommand(bindPluginConnectionCommand, pluginCommandOptions);
  const unbind = useAtomCommand(unbindPluginConnectionCommand, pluginCommandOptions);
  const checkDrift = useAtomCommand(checkConnectionDriftCommand, pluginCommandOptions);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [driftByDep, setDriftByDep] = useState<Readonly<Record<string, FideConnectionDriftStatus>>>(
    {},
  );

  if (dependencies.length === 0) return null;

  const connections = AsyncResult.isSuccess(listResult) ? listResult.value.connections : [];
  const bindings = AsyncResult.isSuccess(listResult) ? listResult.value.bindings : [];
  const effectiveProjectId = projectId ?? entry.enabledProjectIds[0] ?? null;

  const refresh = () => {
    registry.refresh(listAtom);
    registry.refresh(pluginList({ environmentId, input: {} }));
  };

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-medium">Shared connections</h4>
          <p className="text-xs text-muted-foreground">
            Bind declared dependencies to a standalone or plugin-owned MCP connection on this
            environment. Switching accounts requires fresh view approval.
          </p>
        </div>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => registry.refresh(listAtom)}
          disabled={listResult.waiting}
        >
          <RefreshCwIcon className="size-3" />
          Refresh
        </Button>
      </div>

      {effectiveProjectId === null ? (
        <p className="text-xs text-muted-foreground">
          Enable this plugin for a project to bind shared connections.
        </p>
      ) : (
        <div className="space-y-3">
          {dependencies.map((dep) => {
            const currentBinding = bindings.find(
              (b) =>
                b.projectId === effectiveProjectId &&
                b.plugin === entry.name &&
                b.dependencyId === dep.id,
            );
            const currentConnection = currentBinding
              ? connections.find((c) => c.id === currentBinding.connectionId)
              : undefined;
            const drift = driftByDep[dep.id];
            const busy = busyId === dep.id;

            return (
              <div key={dep.id} className="space-y-2 rounded-md border bg-muted/20 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <Link2Icon className="size-3.5 text-muted-foreground" />
                      <span>{dep.title ?? dep.id}</span>
                      {currentBinding?.stale ? (
                        <Badge size="sm" variant="warning">
                          Source changed, re-bind
                        </Badge>
                      ) : currentConnection ? (
                        <Badge size="sm" variant="outline">
                          Bound
                        </Badge>
                      ) : (
                        <Badge size="sm" variant="warning">
                          Unbound
                        </Badge>
                      )}
                    </div>
                    {dep.description ? (
                      <p className="text-xs text-muted-foreground">{dep.description}</p>
                    ) : null}
                    <p className="text-2xs text-muted-foreground">
                      Tools: {dep.tools.map((t) => (t.optional ? `${t.name} (optional)` : t.name)).join(", ")}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {currentConnection ? (
                      <>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={async () => {
                            setBusyId(dep.id);
                            const outcome = await checkDrift({
                              environmentId,
                              input: {
                                projectId: effectiveProjectId,
                                plugin: entry.name,
                                dependencyId: dep.id,
                              },
                            });
                            setBusyId(null);
                            if (outcome._tag === "Success") {
                              setDriftByDep((prev) => ({ ...prev, [dep.id]: outcome.value }));
                            } else {
                              toastManager.add({
                                type: "error",
                                title: "Could not check tool compatibility",
                                description: failureMessage(outcome),
                              });
                            }
                          }}
                        >
                          Check tools
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={async () => {
                            setBusyId(dep.id);
                            const outcome = await unbind({
                              environmentId,
                              input: {
                                projectId: effectiveProjectId,
                                plugin: entry.name,
                                dependencyId: dep.id,
                              },
                            });
                            setBusyId(null);
                            if (outcome._tag === "Success") {
                              refresh();
                            } else {
                              toastManager.add({
                                type: "error",
                                title: "Could not unbind connection",
                                description: failureMessage(outcome),
                              });
                            }
                          }}
                        >
                          <UnlinkIcon className="size-3" />
                          Unbind
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>

                {connections.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No Fide-managed MCP connections on this environment yet.
                    {dep.suggestedServer?.url ? ` Suggested: ${dep.suggestedServer.url}` : ""}
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Select connection for ${dep.id}`}
                      className="h-7 min-w-56 rounded-md border bg-background px-2 text-xs"
                      disabled={busy}
                      value={currentConnection?.id ?? ""}
                      onChange={async (event) => {
                        const nextId = event.target.value;
                        if (!nextId) return;
                        setBusyId(dep.id);
                        const outcome = await bind({
                          environmentId,
                          input: {
                            projectId: effectiveProjectId,
                            plugin: entry.name,
                            dependencyId: dep.id,
                            connectionId: nextId,
                          },
                        });
                        setBusyId(null);
                        if (outcome._tag === "Success") {
                          refresh();
                        } else {
                          toastManager.add({
                            type: "error",
                            title: "Could not bind connection",
                            description: failureMessage(outcome),
                          });
                        }
                      }}
                    >
                      <option value="">Choose a connection…</option>
                      {connections.map((conn) => (
                        <option key={conn.id} value={conn.id}>
                          {formatConnectionIdentity(conn)}
                          {conn.agentEnabled ? "" : " [Agents off]"}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {drift ? (
                  <div className="space-y-1.5 rounded border bg-background p-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{drift.summary}</span>
                      {drift.status !== "ok" && currentConnection ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={askAgent.opening || !askAgent.canOpen(environmentId, null)}
                          onClick={() =>
                            void askAgent.openDraft({
                              environmentId,
                              projectId: effectiveProjectId,
                              prompt: buildRepairConnectionDriftPrompt({
                                pluginName: entry.name,
                                root: entry.root,
                                dependencyId: dep.id,
                                connectionName: currentConnection.serverName,
                                summary: drift.summary,
                                issues: drift.issues.map((issue) => issue.detail),
                              }),
                            })
                          }
                        >
                          <BotIcon className="size-3" />
                          Fix with agent
                        </Button>
                      ) : null}
                    </div>
                    {drift.issues.map((issue) => (
                      <p key={`${issue.tool}:${issue.kind}`} className="text-muted-foreground">
                        • {issue.detail}
                      </p>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
