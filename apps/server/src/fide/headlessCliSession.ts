import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isHeadlessCliSession } from "./cli.ts";

const headlessCliEnvConfig = Config.all({
  sshConnection: Config.String("SSH_CONNECTION").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  sshTty: Config.String("SSH_TTY").pipe(Config.option, Config.map(Option.getOrUndefined)),
  display: Config.String("DISPLAY").pipe(Config.option, Config.map(Option.getOrUndefined)),
  waylandDisplay: Config.String("WAYLAND_DISPLAY").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  wslDistroName: Config.String("WSL_DISTRO_NAME").pipe(
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  wslInterop: Config.String("WSL_INTEROP").pipe(Config.option, Config.map(Option.getOrUndefined)),
  container: Config.String("container").pipe(Config.option, Config.map(Option.getOrUndefined)),
});

/**
 * Resolves whether the current CLI session is headless (SSH or Linux without a graphical display),
 * so `connect.ts` can fall back to the device authorization grant.
 */
export const fideHeadlessSession = Effect.gen(function* () {
  return isHeadlessCliSession(yield* HostProcess.Platform, yield* headlessCliEnvConfig);
});
