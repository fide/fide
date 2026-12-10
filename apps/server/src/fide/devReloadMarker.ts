import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

export const FIDE_DEV_RELOAD_MARKER_ENV = "FIDE_DEV_RELOAD_MARKER";
const DEV_RELOAD_MARKER_TTL = Duration.minutes(1);

// `scripts/dev.ts` writes this marker right before sending SIGTERM on a watch reload, and clears it
// on real stops. Reading consumes it so only that reload keeps the managed tunnel alive.
export const devReloadPending = Effect.gen(function* () {
  const markerPath = yield* Config.String(FIDE_DEV_RELOAD_MARKER_ENV).pipe(
    Config.option,
    Effect.orElseSucceed(Option.none),
  );
  if (Option.isNone(markerPath) || markerPath.value.trim().length === 0) {
    return false;
  }
  const fs = yield* FileSystem.FileSystem;
  const marker = yield* fs.stat(markerPath.value).pipe(Effect.option);
  if (Option.isNone(marker)) {
    return false;
  }
  yield* fs.remove(markerPath.value).pipe(Effect.ignore);
  const now = yield* Clock.currentTimeMillis;
  return Option.match(marker.value.mtime, {
    onNone: () => false,
    onSome: (writtenAt) => now - writtenAt.getTime() < Duration.toMillis(DEV_RELOAD_MARKER_TTL),
  });
});
