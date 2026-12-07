import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export const mcpAppDialogRequestAtom = Atom.make<{
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mcp:use-in-another-app"));

/** Opens the wizard for `environmentId`, or for the one Sharing & access picks when null. */
export function openUseInAnotherApp(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null = null,
): void {
  appAtomRegistry.set(mcpAppDialogRequestAtom, { environmentId, projectId });
}

export function closeUseInAnotherApp(): void {
  appAtomRegistry.set(mcpAppDialogRequestAtom, null);
}
