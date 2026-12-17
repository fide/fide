import * as Clock from "effect/Clock";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { DesktopAppIdentity } from "../app/DesktopAppIdentity.ts";
import { makeIpcMethod } from "../ipc/DesktopIpc.ts";
import { FIDE_AUTH_ATTEMPT } from "../ipc/channels.ts";

const decodeAttempt = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ expires: Schema.Number })),
);

export function isAuthReturn(value: string | undefined, scheme: string) {
  if (!value || value.length > 16384 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === scheme + ":" &&
    url.host === "app" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    ((url.pathname === "/auth/callback" &&
      /^[a-f0-9]{64}$/.test(url.searchParams.get("attempt") ?? "")) ||
      (url.pathname === "/auth/gateway" && url.searchParams.has("result")))
  );
}

export const authAttempt = makeIpcMethod({
  channel: FIDE_AUTH_ATTEMPT,
  payload: Schema.Struct({
    kind: Schema.Literals(["account", "gateway"]),
    value: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.fide.authAttempt")(function* ({ kind, value }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* (yield* DesktopAppIdentity).resolveUserDataPath;
    const file = path.join(dir, "pending-" + kind + ".json");
    if (value === null) yield* fs.remove(file, { force: true });
    else if (value !== undefined) {
      yield* fs.writeFileString(file, value, { mode: 0o600 });
    } else if (yield* fs.exists(file)) {
      const raw = yield* fs.readFileString(file);
      const record = decodeAttempt(raw);
      if (Option.isSome(record) && record.value.expires > (yield* Clock.currentTimeMillis))
        return raw;
      yield* fs.remove(file, { force: true });
      return yield* Effect.die(
        new Error("Desktop authorization expired or unreadable. Please retry."),
      );
    }
    return null;
  }),
});
