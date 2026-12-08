import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { FIDE_CLIENT_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "~/connection/runtime";

import { isUnsupportedRpc } from "../plugins/pluginScope";

export const clientAccessList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-client:list",
  tag: WS_METHODS.fideClientList,
  idleTtlMs: 60_000,
});
export const configureClientAccessCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-client:configure",
  tag: WS_METHODS.fideClientConfigure,
});
export const createEnvironmentApiKeyCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-environment-api-key:create",
  tag: WS_METHODS.fideEnvironmentApiKeyCreate,
});
export const updateEnvironmentApiKeyCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-environment-api-key:update",
  tag: WS_METHODS.fideEnvironmentApiKeyUpdate,
});
export const revokeEnvironmentApiKeyCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-environment-api-key:revoke",
  tag: WS_METHODS.fideEnvironmentApiKeyRevoke,
});

/** The page shows each failure next to what failed. */
export const clientAccessCommandOptions = { reportFailure: false, reportDefect: false } as const;

const clientAccessMethods: ReadonlySet<string> = new Set(Object.values(FIDE_CLIENT_WS_METHODS));

export const isUnsupportedClientAccessRpc = (cause: Cause.Cause<unknown>) =>
  isUnsupportedRpc(cause, clientAccessMethods);
