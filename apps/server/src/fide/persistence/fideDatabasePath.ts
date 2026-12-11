// @effect-diagnostics nodeBuiltinImport:off - also used by the standalone launcher.
import * as NodePath from "node:path";

/** The Fide database beside the logical (unresolved) `statev2.sqlite` path the launcher is given. */
export const fideDatabasePathFor = (databasePath: string) =>
  NodePath.join(NodePath.dirname(databasePath), "fide-state.sqlite");
