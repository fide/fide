import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { devReloadPending, FIDE_DEV_RELOAD_MARKER_ENV } from "./devReloadMarker.ts";

const withMarkerEnv = (markerPath: string | undefined) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env: markerPath === undefined ? {} : { [FIDE_DEV_RELOAD_MARKER_ENV]: markerPath },
    }),
  );

describe("devReloadPending", () => {
  it.effect("returns false when the env var is unset or the marker file is absent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-dev-reload-test-" });
      const missing = path.join(dir, "missing.marker");

      expect(yield* devReloadPending.pipe(Effect.provide(withMarkerEnv(undefined)))).toBe(false);
      expect(yield* devReloadPending.pipe(Effect.provide(withMarkerEnv(missing)))).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("consumes a fresh reload marker once", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-dev-reload-test-" });
      const markerPath = path.join(dir, "reload.marker");
      yield* fs.writeFileString(markerPath, "");
      const info = yield* fs.stat(markerPath);
      const writtenAt = Option.getOrThrow(info.mtime).getTime();
      yield* TestClock.setTime(writtenAt + 5_000);

      expect(yield* devReloadPending.pipe(Effect.provide(withMarkerEnv(markerPath)))).toBe(true);
      expect(yield* fs.exists(markerPath)).toBe(false);
      expect(yield* devReloadPending.pipe(Effect.provide(withMarkerEnv(markerPath)))).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("ignores and removes a stale reload marker older than one minute", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "fide-dev-reload-test-" });
      const markerPath = path.join(dir, "stale.marker");
      yield* fs.writeFileString(markerPath, "");
      const info = yield* fs.stat(markerPath);
      const writtenAt = Option.getOrThrow(info.mtime).getTime();
      yield* TestClock.setTime(writtenAt + 61_000);

      expect(yield* devReloadPending.pipe(Effect.provide(withMarkerEnv(markerPath)))).toBe(false);
      expect(yield* fs.exists(markerPath)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
