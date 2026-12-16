// Fide's check:changed: upstream's scripts/check-changed.ts, minus Vitest browser tests,
// repo-wide knip:check (which also imports apps/mobile/metro.config.js), and i18n:check
// (Fide leaves upstream locale catalogs untouched). Run `pnpm run knip:check` explicitly when needed.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { checkChangedCommand } from "../check-changed.ts";

const BROWSER_TEST = /\.browser\.test\.[cm]?[jt]sx?$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;

/**
 * The arguments of a `vp test run` step without its browser test files, `null` when no test
 * files remain (running Vitest with none would run every test), or the arguments unchanged.
 */
export function withoutBrowserTests(args: ReadonlyArray<unknown>): ReadonlyArray<unknown> | null {
  const run = args.findIndex((arg, index) => arg === "test" && args[index + 1] === "run");
  if (run === -1 || !args.some((arg) => typeof arg === "string" && BROWSER_TEST.test(arg))) {
    return args;
  }
  const kept = args.filter((arg) => typeof arg !== "string" || !BROWSER_TEST.test(arg));
  return kept.some((arg) => typeof arg === "string" && TEST.test(arg)) ? kept : null;
}

const SKIPPED_RUN_SCRIPTS = new Set(["knip:check", "i18n:check"]);

/**
 * Whether a spawned command is a repo-wide `vp run <script>` step Fide skips in `check:changed`.
 */
export function isSkippedRunScript(args: ReadonlyArray<unknown>): boolean {
  return (
    args.findIndex(
      (arg, index) =>
        arg === "run" &&
        typeof args[index + 1] === "string" &&
        SKIPPED_RUN_SCRIPTS.has(args[index + 1] as string),
    ) !== -1
  );
}

const skipped = ChildProcessSpawner.makeHandle({
  pid: ChildProcessSpawner.ProcessId(0),
  exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
  exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
  isRunning: Effect.succeed(false),
  kill: () => Effect.void,
  unref: Effect.succeed(Effect.void),
  stdin: Sink.drain,
  stdout: Stream.empty,
  stderr: Stream.empty,
  all: Stream.empty,
  getInputFd: () => Sink.drain,
  getOutputFd: () => Stream.empty,
});

const spawnerWithoutBrowserTests = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return ChildProcessSpawner.make((command) => {
      if (!ChildProcess.isStandardCommand(command)) return spawner.spawn(command);
      if (isSkippedRunScript(command.args)) return Effect.succeed(skipped);
      const args = withoutBrowserTests(command.args);
      if (args === null) return Effect.succeed(skipped);
      if (args === command.args) return spawner.spawn(command);
      return spawner.spawn(
        ChildProcess.make(command.command, args as Array<string>, command.options),
      );
    });
  }),
);

// Later layers win, so this spawner replaces the one in NodeServices.layer.
export const fideCheckChangedLayer = Layer.merge(
  NodeServices.layer,
  spawnerWithoutBrowserTests.pipe(Layer.provide(NodeServices.layer)),
);

if (import.meta.main) {
  Command.run(checkChangedCommand, { version: "0.0.0" }).pipe(
    Effect.provide(fideCheckChangedLayer),
    NodeRuntime.runMain,
  );
}
