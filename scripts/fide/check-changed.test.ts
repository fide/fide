import * as NodeAssert from "node:assert/strict";
import * as Effect from "effect/Effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { describe, it } from "@effect/vitest";

import { fideCheckChangedLayer, isSkippedRunScript, withoutBrowserTests } from "./check-changed.ts";

describe("Fide check:changed", () => {
  it("drops browser tests from a test step and skips a step left with none", () => {
    const unit = "apps/web/src/fide/cloudConnections.test.ts";
    const browser = "apps/web/src/components/ChatView.browser.test.tsx";
    NodeAssert.deepStrictEqual(
      withoutBrowserTests(["test", "run", "--passWithNoTests", unit, browser]),
      ["test", "run", "--passWithNoTests", unit],
    );
    NodeAssert.strictEqual(
      withoutBrowserTests(["test", "run", "--passWithNoTests", browser]),
      null,
    );
    const lint = ["lint", browser];
    NodeAssert.strictEqual(withoutBrowserTests(lint), lint);
  });

  it.effect("skips a browser-only test step without spawning Vitest", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner.spawn(
        ChildProcess.make("vp", ["test", "run", "--passWithNoTests", "a.browser.test.tsx"]),
      );
      NodeAssert.strictEqual(handle.pid, 0);
    }).pipe(Effect.scoped, Effect.provide(fideCheckChangedLayer)),
  );

  it.effect("skips repo-wide knip:check and i18n:check without spawning them", () =>
    Effect.gen(function* () {
      NodeAssert.strictEqual(isSkippedRunScript(["run", "knip:check"]), true);
      NodeAssert.strictEqual(isSkippedRunScript(["run", "i18n:check"]), true);
      NodeAssert.strictEqual(isSkippedRunScript(["run", "typecheck"]), false);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const knip = yield* spawner.spawn(ChildProcess.make("vp", ["run", "knip:check"]));
      const i18n = yield* spawner.spawn(ChildProcess.make("vp", ["run", "i18n:check"]));
      NodeAssert.strictEqual(knip.pid, 0);
      NodeAssert.strictEqual(i18n.pid, 0);
    }).pipe(Effect.scoped, Effect.provide(fideCheckChangedLayer)),
  );
});
