// @effect-diagnostics nodeBuiltinImport:off -- Runs the probe as the load hook's own Node process.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { expect, it } from "@effect/vitest";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const repo = NodePath.resolve(import.meta.dirname, "../../../..");

/**
 * Users must read Fide in server status text. Vitest runs upstream text unchanged, so a child
 * process loads the upstream status module with the source loader `node src/bin.ts` uses.
 */
it("shows a disabled provider's status with Fide wording", async () => {
  const { stdout } = await execFile(
    process.execPath,
    [
      "--import",
      NodePath.join(repo, "packages/shared/src/fide/agentTextRegister.ts"),
      NodePath.join(import.meta.dirname, "uiStatusTextProbe.ts"),
    ],
    { cwd: repo },
  );
  expect(JSON.parse(stdout)).toEqual({ message: "Pi is disabled in Fide settings." });
});
