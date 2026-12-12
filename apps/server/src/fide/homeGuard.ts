import * as HostProcess from "@t3tools/shared/HostProcess";
import { validateFideHome } from "@t3tools/shared/fide/homeGuard";
import * as Effect from "effect/Effect";
import * as CliError from "effect/cli/CliError";

import { isFideCliActive } from "./cli.ts";

/**
 * Refuses T3 Code homes before `resolveServerConfig` creates directories or opens SQLite.
 * Gated on `isFideCliActive()` so upstream unit tests stay unchanged.
 */
export const assertFideServerHome = Effect.fn("fide.assertServerHome")(function* (input: {
  readonly baseDir: string;
  readonly dbPath: string;
  readonly writeMarker: boolean;
}) {
  if (!isFideCliActive()) return;
  const homeDir = yield* HostProcess.HomeDirectory;
  const result = validateFideHome({
    baseDir: input.baseDir,
    dbPath: input.dbPath,
    homeDir,
    writeMarker: input.writeMarker,
  });
  if (!result.ok) {
    return yield* new CliError.UserError({
      cause: result.reason,
      userMessage: result.reason,
    });
  }
});
