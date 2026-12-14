import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";

import { request } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "~/connection/runtime";
import { environmentAtomList } from "~/state/environmentAtomList";
import { serverEnvironment } from "~/state/server";

import { describeFailure } from "./pluginScope";

export const pluginList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:list",
  tag: WS_METHODS.fidePluginsList,
  idleTtlMs: 60_000,
});
const overlapInputs = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => [
    get(pluginList({ environmentId, input: {} })),
    get(serverEnvironment.settingsValueAtom(environmentId)),
  ]),
);
export const pluginOverlaps = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:overlaps",
  tag: WS_METHODS.fidePluginsOverlaps,
  refreshTrigger: ({ environmentId }) => overlapInputs(environmentId),
  idleTtlMs: 60_000,
});
/** The lists of several environments at once, keyed by `environmentIdsKey`. */
export const pluginLists = environmentAtomList("web-fide-plugins-lists", (environmentId) =>
  pluginList({ environmentId, input: {} }),
);
export const prepareCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:prepare",
  tag: WS_METHODS.fidePluginsPrepare,
});
export const exportBundleCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:export-bundle",
  tag: WS_METHODS.fidePluginsExportBundle,
});
export const prepareBundleCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:prepare-bundle",
  tag: WS_METHODS.fidePluginsPrepareBundle,
});
export const discardCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:discard",
  tag: WS_METHODS.fidePluginsDiscard,
});
export const installCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:install",
  tag: WS_METHODS.fidePluginsInstall,
});
export const uninstallCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:uninstall",
  tag: WS_METHODS.fidePluginsUninstall,
});
export const setProjectEnabledCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:set-project-enabled",
  tag: WS_METHODS.fidePluginsSetProjectEnabled,
});
export const updateInputsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:update-inputs",
  tag: WS_METHODS.fidePluginsUpdateInputs,
});
export const retryCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:retry",
  tag: WS_METHODS.fidePluginsRetry,
});
export const oauthStartCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:oauth-start",
  tag: WS_METHODS.fidePluginsOAuthStart,
});
export const oauthCompleteCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:oauth-complete",
  tag: WS_METHODS.fidePluginsOAuthComplete,
});
export const oauthWaitCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:oauth-wait",
  tag: WS_METHODS.fidePluginsOAuthWait,
});
export const oauthSignOutCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:oauth-sign-out",
  tag: WS_METHODS.fidePluginsOAuthSignOut,
});

export const pluginFilesList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:list-files",
  tag: WS_METHODS.fidePluginsListFiles,
  idleTtlMs: 60_000,
});
export const readPluginFileCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:read-file",
  tag: WS_METHODS.fidePluginsReadFile,
});
/** Connects to one standalone MCP server to list its tools and the local scripts it runs. */
export const mcpServerInspection = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:inspect-mcp-server",
  tag: WS_METHODS.fidePluginsInspectMcpServer,
  idleTtlMs: 30_000,
});
/** One plugin, skill or MCP script file, for views that show it as soon as they open. */
export const pluginFile = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:read-file",
  tag: WS_METHODS.fidePluginsReadFile,
  idleTtlMs: 30_000,
});
export const setServerEnabledCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:set-server-enabled",
  tag: WS_METHODS.fidePluginsSetServerEnabled,
});
export const setToolEnabledCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:set-tool-enabled",
  tag: WS_METHODS.fidePluginsSetToolEnabled,
});
export const callToolCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:call-tool",
  tag: WS_METHODS.fidePluginsCallTool,
});
export const writeSkillFileCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:write-skill-file",
  tag: WS_METHODS.fidePluginsWriteSkillFile,
});
export const createSkillCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:create-skill",
  tag: WS_METHODS.fidePluginsCreateSkill,
});
export const deleteSkillCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:delete-skill",
  tag: WS_METHODS.fidePluginsDeleteSkill,
});

export const nativeMcpList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:list-native-mcp",
  tag: WS_METHODS.fidePluginsListNativeMcp,
  execute: Effect.fn(function* (input, emit) {
    const list = yield* request(WS_METHODS.fidePluginsListNativeMcp, input);
    if (!list.hasIconLookups) return list;
    yield* emit(list);
    const icons = yield* request(WS_METHODS.fidePluginsNativeMcpIcons, input);
    return {
      ...list,
      servers: list.servers.map((server) => {
        const icon = icons[server.fingerprint];
        return icon ? { ...server, icon } : server;
      }),
    };
  }),
  idleTtlMs: 30_000,
});
export const nativeMcpInspection = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:inspect-native-mcp",
  tag: WS_METHODS.fidePluginsInspectNativeMcp,
  idleTtlMs: 30_000,
});
export const callNativeMcpToolCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:call-native-mcp-tool",
  tag: WS_METHODS.fidePluginsCallNativeMcpTool,
});
export const removeNativeMcpCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:remove-native-mcp",
  tag: WS_METHODS.fidePluginsRemoveNativeMcp,
});
export const setNativeMcpEnabledCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:set-native-mcp-enabled",
  tag: WS_METHODS.fidePluginsSetNativeMcpEnabled,
});
export const moveNativeMcpToFideCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:move-native-mcp-to-fide",
  tag: WS_METHODS.fidePluginsMoveNativeMcpToFide,
});
export const setToolOverrideCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:set-tool-override",
  tag: WS_METHODS.fidePluginsSetToolOverride,
});

export const failureMessage = (outcome: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => describeFailure(squashAtomCommandFailure(outcome));

/**
 * Plugin commands report their own failures in the UI. A server that predates a request answers
 * with a defect the caller recognizes (`isUnsupportedPluginRpc`), which is not worth a log line.
 */
export const pluginCommandOptions = { reportFailure: false, reportDefect: false } as const;
export const approveHooksCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:approve-hooks",
  tag: WS_METHODS.fidePluginsApproveHooks,
});
export const pluginViewAccessCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:view-access",
  tag: WS_METHODS.fidePluginViewAccess,
});
export const openPluginViewCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:open-view",
  tag: WS_METHODS.fidePluginOpenView,
});
export const pluginViewCallCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:view-call",
  tag: WS_METHODS.fidePluginViewCall,
});
export const pluginViewWatchSubscription = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-stream:fide-plugins:watch-view",
    tag: WS_METHODS.fidePluginWatchView,
    idleTtlMs: 5_000,
  },
);
export const grantPluginEditAccessCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:grant-edit-access",
  tag: WS_METHODS.fidePluginGrantEditAccess,
});
export const pluginConnectionsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-plugins:list-connections",
  tag: WS_METHODS.fidePluginsListConnections,
  idleTtlMs: 30_000,
});
export const bindPluginConnectionCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:bind-connection",
  tag: WS_METHODS.fidePluginsBindConnection,
});
export const unbindPluginConnectionCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:unbind-connection",
  tag: WS_METHODS.fidePluginsUnbindConnection,
});
export const checkConnectionDriftCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-plugins:check-connection-drift",
  tag: WS_METHODS.fidePluginsCheckConnectionDrift,
});
