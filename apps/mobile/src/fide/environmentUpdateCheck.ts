import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";

import { findEnvironmentUpdate } from "../features/settings/environment-maintenance";

export type FideEnvironmentReleaseSource = () => Promise<ExecutionEnvironmentDescriptor>;

/**
 * Reads an environment descriptor so Fide servers check `fide/fide` releases while stock T3
 * servers check `pingdotgg/t3code`.
 */
export async function readFideEnvironmentReleaseTarget(
  readEnvironment: FideEnvironmentReleaseSource,
): Promise<{
  readonly fromVersion: string;
  readonly findUpdate: (signal: AbortSignal) => Promise<string | null>;
}> {
  const { serverVersion: fromVersion, capabilities } = await readEnvironment();
  const fideServer = capabilities.fideServer === true;
  return {
    fromVersion,
    findUpdate: (signal) => findEnvironmentUpdate(fromVersion, signal, fideServer),
  };
}
