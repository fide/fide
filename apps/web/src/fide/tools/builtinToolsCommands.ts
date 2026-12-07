import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { FIDE_BUILTIN_TOOLS_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";

import { connectionAtomRuntime } from "~/connection/runtime";

import { isUnsupportedRpc } from "../plugins/pluginScope";

export const builtinToolsPolicy = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fide-tools:builtin-policy",
  tag: WS_METHODS.fideToolsGetBuiltinPolicy,
  idleTtlMs: 60_000,
});
export const setBuiltinToolsPolicyCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:fide-tools:set-builtin-policy",
  tag: WS_METHODS.fideToolsSetBuiltinPolicy,
});

const builtinToolsMethods: ReadonlySet<string> = new Set(
  Object.values(FIDE_BUILTIN_TOOLS_WS_METHODS),
);

export const isUnsupportedBuiltinToolsRpc = (cause: Cause.Cause<unknown>) =>
  isUnsupportedRpc(cause, builtinToolsMethods);
