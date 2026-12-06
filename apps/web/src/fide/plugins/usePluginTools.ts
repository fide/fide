import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useContext, useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";

import type { CallTool } from "./McpToolRunner";
import {
  callToolCommand,
  failureMessage,
  pluginCommandOptions,
  pluginList,
  setToolEnabledCommand,
  setToolOverrideCommand,
} from "./pluginCommands";
import { isUnsupportedPluginRpc } from "./pluginScope";

export type ToolCallTarget =
  | { readonly kind: "plugin"; readonly plugin: string }
  | {
      readonly kind: "standalone";
      readonly serverName: string;
      readonly projectId: ProjectId | null;
    };

/** `onCallTool` for `McpToolDetails`: runs a tool of one plugin or standalone MCP server. */
export function useCallTool(environmentId: EnvironmentId, target: ToolCallTarget): CallTool {
  const run = useAtomCommand(callToolCommand, pluginCommandOptions);
  return (toolName, args) =>
    run({
      environmentId,
      input:
        target.kind === "plugin"
          ? { kind: "plugin", plugin: target.plugin, toolName, arguments: { ...args } }
          : {
              kind: "standalone",
              serverName: target.serverName,
              ...(target.projectId === null ? {} : { projectId: target.projectId }),
              toolName,
              arguments: { ...args },
            },
    }).then((outcome) =>
      outcome._tag === "Failure"
        ? {
            ok: false,
            error: isUnsupportedPluginRpc(outcome.cause)
              ? "This environment's server can't run tools. Update Fide there to try them."
              : failureMessage(outcome),
          }
        : { ok: true, result: outcome.value },
    );
}

/**
 * Per-tool switches for one plugin. `disabledTools` is the plugin list's value; until the list
 * refreshes after a change, the entry the server returned is shown so switches don't flick back.
 */
export function usePluginToolSwitches(
  environmentId: EnvironmentId,
  plugin: string,
  disabledTools: readonly string[] | undefined,
) {
  const registry = useContext(RegistryContext);
  const run = useAtomCommand(setToolEnabledCommand, pluginCommandOptions);
  const [togglingTools, setTogglingTools] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [written, setWritten] = useState<{
    readonly base: readonly string[] | undefined;
    readonly disabled: readonly string[];
  } | null>(null);

  const current =
    written !== null && written.base === disabledTools ? written.disabled : (disabledTools ?? []);

  const setToggling = (toolName: string, on: boolean) =>
    setTogglingTools((previous) => {
      const next = new Set(previous);
      if (on) next.add(toolName);
      else next.delete(toolName);
      return next;
    });

  const onToggleTool = (toolName: string, enabled: boolean) => {
    setError(null);
    setToggling(toolName, true);
    const base = disabledTools;
    void run({ environmentId, input: { name: plugin, toolName, enabled } }).then((outcome) => {
      setToggling(toolName, false);
      if (outcome._tag === "Failure") {
        setError(
          isUnsupportedPluginRpc(outcome.cause)
            ? "This environment's server can't turn single tools off. Update Fide there first."
            : failureMessage(outcome),
        );
        return;
      }
      setWritten({ base, disabled: outcome.value.disabledTools ?? [] });
      registry.refresh(pluginList({ environmentId, input: {} }));
    });
  };

  return { disabledTools: new Set(current), togglingTools, onToggleTool, error };
}

/**
 * Per-tool description overrides for one plugin. `saveDescription` resolves to an error message,
 * or null once saved; `null` as the description restores the server's own.
 */
export function usePluginToolOverrides(environmentId: EnvironmentId, plugin: string) {
  const registry = useContext(RegistryContext);
  const run = useAtomCommand(setToolOverrideCommand, pluginCommandOptions);
  const [savingTools, setSavingTools] = useState<ReadonlySet<string>>(new Set());

  const setSaving = (toolName: string, on: boolean) =>
    setSavingTools((previous) => {
      const next = new Set(previous);
      if (on) next.add(toolName);
      else next.delete(toolName);
      return next;
    });

  const saveDescription = (toolName: string, description: string | null) => {
    setSaving(toolName, true);
    return run({ environmentId, input: { name: plugin, toolName, description } }).then(
      (outcome) => {
        setSaving(toolName, false);
        if (outcome._tag === "Failure") {
          return isUnsupportedPluginRpc(outcome.cause)
            ? "This environment's server can't override tool descriptions. Update Fide there first."
            : failureMessage(outcome);
        }
        registry.refresh(pluginList({ environmentId, input: {} }));
        return null;
      },
    );
  };

  return { savingTools, saveDescription };
}
