import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { type ScopedThreadRef, WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";

const threadOrigin = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:t3-import:thread-origin",
  tag: WS_METHODS.fideT3ImportThreadOrigin,
});

export function useT3Imported(threadRef: ScopedThreadRef) {
  const { environmentId, threadId } = threadRef;
  const supported =
    useServerConfigs().get(environmentId)?.environment.capabilities.fideT3Import === true;
  const origin = useEnvironmentQuery(
    supported ? threadOrigin({ environmentId, input: { threadId } }) : null,
  );
  return origin.data === true;
}

export function FideT3ImportedLabel({ threadRef }: { threadRef: ScopedThreadRef }) {
  if (!useT3Imported(threadRef)) return null;
  return <p className="px-4.5 pt-3 text-xs text-muted-foreground">Imported from T3 Code</p>;
}
