import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { environmentIdsKey } from "~/state/environmentAtomList";

import { pluginLists } from "./pluginCommands";

/**
 * Total installed plugins across the given environments, or `null` while any list is still
 * loading or unavailable (so tab counts never flash a misleading 0).
 */
export function useFidePluginCount(environmentIds: readonly EnvironmentId[]): number | null {
  const results = useAtomValue(pluginLists(environmentIdsKey(environmentIds)));
  if (environmentIds.length === 0 || results.length !== environmentIds.length) return null;
  let total = 0;
  for (const result of results) {
    if (!AsyncResult.isSuccess(result)) return null;
    total += result.value.plugins.length;
  }
  return total;
}
