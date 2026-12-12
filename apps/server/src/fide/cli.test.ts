import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";

import { type CliServerFlags, resolveServerConfig } from "../cli/config.ts";
import { NoRunningServerError } from "../cli/pair.ts";
import { CliUpdateError } from "../cli/update.ts";
import {
  applyFideCliDefaults,
  bootServiceIdentity,
  cliBinaryName,
  FIDE_DEFAULT_PORT,
  isHeadlessCliSession,
  resolveDefaultPort,
  setFideCliActiveForTest,
} from "./cli.ts";
import { fideCliBrandingLayer, rebrandCliText, shouldRebrandConsoleOutput } from "./cliBrand.ts";

const emptyServerFlags = (dir: string): CliServerFlags => ({
  mode: Option.none(),
  port: Option.none(),
  host: Option.none(),
  baseDir: Option.some(dir),
  cwd: Option.some(dir),
  devUrl: Option.none(),
  noBrowser: Option.none(),
  bootstrapFd: Option.none(),
  autoBootstrapProjectFromCwd: Option.none(),
  logWebSocketEvents: Option.none(),
  tailscaleServeEnabled: Option.none(),
  tailscaleServePort: Option.none(),
  lan: Option.none(),
});

describe("fide CLI defaults", () => {
  afterEach(() => {
    setFideCliActiveForTest(false);
  });

  it("brands the missing pairing server error before it reaches the logger", () => {
    setFideCliActiveForTest(true);
    const error = new NoRunningServerError({
      checkedStatePaths: ["/tmp/fide/userdata/server-runtime.json"],
      inLinkedWorktree: false,
      serveCommand: "fide serve",
      connectCommand: "fide connect",
    });

    expect(error.message).toBe(
      [
        "No running Fide server found.",
        "  checked /tmp/fide/userdata/server-runtime.json",
        "Start one with `fide serve`, or connect this machine with Fide: `fide connect`.",
      ].join("\n"),
    );
  });

  it("fills Fide defaults without setting T3CODE_PORT so automatic port fallback stays active", () => {
    const env: Record<string, string | undefined> = {};
    applyFideCliDefaults(env, "/home/tester");

    expect(env.T3CODE_HOME).toBe("/home/tester/.fide");
    expect(env.T3CODE_RELAY_URL).toBe("https://relay.fide.work");
    expect(env.T3CODE_HOSTED_APP_URL).toBe("https://fide.work");
    expect(env.T3CODE_TELEMETRY_HOST).toBe("https://ingest.fide.work");
    expect(env.T3CODE_TELEMETRY_KEY).toBe("phc_qD86Dd44vXksciza88PRpJTF5CtQoVgF9H3Rk8jMGqrr");
    expect(env.T3CODE_TELEMETRY_ENABLED).toBeUndefined();
    expect(env.T3CODE_PORT).toBeUndefined();
    expect(resolveDefaultPort(3773)).toBe(FIDE_DEFAULT_PORT);
    expect(cliBinaryName()).toBe("fide");
  });

  it("keeps Fide ingest defaults active when telemetry is opted in or out without touching upstream ingest", () => {
    const optedIn: Record<string, string | undefined> = { FIDE_TELEMETRY_ENABLED: "true" };
    applyFideCliDefaults(optedIn, "/home/tester");
    expect(optedIn.T3CODE_TELEMETRY_ENABLED).toBe("true");
    expect(optedIn.T3CODE_TELEMETRY_HOST).toBe("https://ingest.fide.work");
    expect(optedIn.T3CODE_TELEMETRY_KEY).toBe("phc_qD86Dd44vXksciza88PRpJTF5CtQoVgF9H3Rk8jMGqrr");

    const optedOutFide: Record<string, string | undefined> = { FIDE_TELEMETRY_ENABLED: "false" };
    applyFideCliDefaults(optedOutFide, "/home/tester");
    expect(optedOutFide.T3CODE_TELEMETRY_ENABLED).toBe("false");
    expect(optedOutFide.T3CODE_TELEMETRY_HOST).toBe("https://ingest.fide.work");

    const optedOutT3: Record<string, string | undefined> = { T3CODE_TELEMETRY_ENABLED: "false" };
    applyFideCliDefaults(optedOutT3, "/home/tester");
    expect(optedOutT3.T3CODE_TELEMETRY_ENABLED).toBe("false");
  });

  it("ignores ambient T3CODE_HOME so fide never accidentally touches ~/.t3, while honoring FIDE_HOME", () => {
    const inherited: Record<string, string | undefined> = { T3CODE_HOME: "/home/tester/.t3" };
    applyFideCliDefaults(inherited, "/home/tester");
    expect(inherited.T3CODE_HOME).toBe("/home/tester/.fide");

    const explicit: Record<string, string | undefined> = {
      T3CODE_HOME: "/home/tester/.t3",
      FIDE_HOME: "/tmp/custom-fide",
    };
    applyFideCliDefaults(explicit, "/home/tester");
    expect(explicit.T3CODE_HOME).toBe("/tmp/custom-fide");

    const t3Dev: Record<string, string | undefined> = { T3CODE_HOME: "/home/tester/.t3/dev" };
    applyFideCliDefaults(t3Dev, "/home/tester");
    expect(t3Dev.T3CODE_HOME).toBe("/home/tester/.fide");
  });

  it("keeps a T3CODE_HOME outside ~/.t3, as service units and scratch homes set it", () => {
    const env: Record<string, string | undefined> = { T3CODE_HOME: "/tmp/scratch-home" };
    applyFideCliDefaults(env, "/home/tester");
    expect(env.T3CODE_HOME).toBe("/tmp/scratch-home");
  });

  it("maps explicit FIDE_PORT onto T3CODE_PORT", () => {
    const env: Record<string, string | undefined> = { FIDE_PORT: "4123" };
    applyFideCliDefaults(env, "/home/tester");

    expect(env.T3CODE_PORT).toBe("4123");
  });

  it("maps explicit FIDE_HOST onto T3CODE_HOST", () => {
    const env: Record<string, string | undefined> = { FIDE_HOST: "0.0.0.0" };
    applyFideCliDefaults(env, "/home/tester");

    expect(env.T3CODE_HOST).toBe("0.0.0.0");
  });

  it("maps documented FIDE_* settings with FIDE_* winning over T3CODE_* while leaving launcher keys unmapped", () => {
    const fideOnly: Record<string, string | undefined> = {
      FIDE_GROK_PROBE_TIMEOUT_MS: "15000",
      FIDE_WORKFLOWS: "true",
      FIDE_OTLP_TRACES_URL: "http://collector:4318/v1/traces",
      FIDE_TELEMETRY_HOST: "https://ingest.fide.work",
      FIDE_TELEMETRY_KEY: "phc_fide_test_key",
      FIDE_TELEMETRY_FLUSH_BATCH_SIZE: "50",
      FIDE_TRACE_MIN_LEVEL: "Debug",
      FIDE_RELAY_CLIENT_OTLP_TRACES_URL: "https://api.axiom.co/v1/traces",
      FIDE_RELAY_CLIENT_OTLP_TRACES_DATASET: "fide-relay-traces",
      FIDE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "xaat-test",
    };
    applyFideCliDefaults(fideOnly, "/home/tester");
    expect(fideOnly.T3CODE_CURSOR_PROBE_TIMEOUT_MS).toBe("15000");
    expect(fideOnly.T3CODE_WORKFLOWS).toBe("true");
    expect(fideOnly.T3CODE_OTLP_TRACES_URL).toBe("http://collector:4318/v1/traces");
    expect(fideOnly.T3CODE_TELEMETRY_HOST).toBe("https://ingest.fide.work");
    expect(fideOnly.T3CODE_TELEMETRY_KEY).toBe("phc_fide_test_key");
    expect(fideOnly.T3CODE_TELEMETRY_FLUSH_BATCH_SIZE).toBe("50");
    expect(fideOnly.T3CODE_TRACE_MIN_LEVEL).toBe("Debug");
    expect(fideOnly.T3CODE_RELAY_CLIENT_OTLP_TRACES_URL).toBe("https://api.axiom.co/v1/traces");
    expect(fideOnly.T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET).toBe("fide-relay-traces");
    expect(fideOnly.T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN).toBe("xaat-test");

    const t3Only: Record<string, string | undefined> = {
      T3CODE_CURSOR_PROBE_TIMEOUT_MS: "9000",
      T3CODE_PORT_DISCOVERY: "false",
      T3CODE_TELEMETRY_HOST: "https://t3-compat.example",
      T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "compat-dataset",
    };
    applyFideCliDefaults(t3Only, "/home/tester");
    expect(t3Only.T3CODE_CURSOR_PROBE_TIMEOUT_MS).toBe("9000");
    expect(t3Only.T3CODE_PORT_DISCOVERY).toBe("false");
    expect(t3Only.T3CODE_TELEMETRY_HOST).toBe("https://t3-compat.example");
    expect(t3Only.T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET).toBe("compat-dataset");

    const both: Record<string, string | undefined> = {
      FIDE_GROK_PROBE_TIMEOUT_MS: "20000",
      T3CODE_CURSOR_PROBE_TIMEOUT_MS: "5000",
      FIDE_TELEMETRY_HOST: "https://ingest.fide.work",
      T3CODE_TELEMETRY_HOST: "https://ingest.t3.codes",
      FIDE_BOOTSTRAP_FD: "99",
      FIDE_MODE: "desktop",
      FIDE_DESKTOP_WS_URL: "ws://bad",
    };
    applyFideCliDefaults(both, "/home/tester");
    expect(both.T3CODE_TELEMETRY_HOST).toBe("https://ingest.fide.work");
    expect(both.T3CODE_CURSOR_PROBE_TIMEOUT_MS).toBe("20000");
    expect(both.T3CODE_BOOTSTRAP_FD).toBeUndefined();
    expect(both.T3CODE_MODE).toBeUndefined();
    expect(both.T3CODE_DESKTOP_WS_URL).toBeUndefined();
  });

  it("keeps upstream port and binary defaults until the program entry applies Fide defaults", () => {
    expect(resolveDefaultPort(3773)).toBe(3773);
    expect(cliBinaryName()).toBe("t3");
    expect(bootServiceIdentity().name).toBe("t3code");
    expect(bootServiceIdentity().launchdLabel).toBe("com.t3tools.t3code.service");
    applyFideCliDefaults({}, "/home/tester");
    expect(resolveDefaultPort(3773)).toBe(FIDE_DEFAULT_PORT);
    expect(cliBinaryName()).toBe("fide");
  });

  it("isolates fide boot service identity from t3code", () => {
    applyFideCliDefaults({}, "/home/tester");
    expect(bootServiceIdentity()).toEqual({
      name: "fide",
      launchdLabel: "work.fide.code.service",
      description: "Fide server",
    });
  });

  it("detects headless Linux sessions without DISPLAY/WAYLAND_DISPLAY while keeping GUI and WSL interactive", () => {
    expect(isHeadlessCliSession("linux", {})).toBe(true);
    expect(isHeadlessCliSession("linux", { display: ":0" })).toBe(false);
    expect(isHeadlessCliSession("linux", { waylandDisplay: "wayland-0" })).toBe(false);
    expect(isHeadlessCliSession("linux", { display: ":0", sshConnection: "1 2 3 4" })).toBe(true);
    expect(isHeadlessCliSession("linux", { wslDistroName: "Ubuntu" })).toBe(false);
    expect(isHeadlessCliSession("linux", { wslDistroName: "Ubuntu", container: "docker" })).toBe(
      true,
    );
    expect(isHeadlessCliSession("darwin", {})).toBe(false);
    expect(isHeadlessCliSession("darwin", { sshTty: "/dev/pts/0" })).toBe(true);
    expect(isHeadlessCliSession("win32", {})).toBe(false);
  });

  it.effect("prefers FIDE_DEFAULT_PORT in resolveServerConfig and falls back when occupied", () =>
    Effect.gen(function* () {
      setFideCliActiveForTest(true);
      const fs = yield* FileSystem.FileSystem;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "fide-port-test-" });
      const preferredCalls: Array<number> = [];
      const config = yield* resolveServerConfig(emptyServerFlags(tmp), Option.none(), {
        selectAutomaticPort: (preferred) => {
          preferredCalls.push(preferred);
          // Simulate FIDE_DEFAULT_PORT already taken and falling back to an OS-assigned port.
          return Effect.succeed(48123);
        },
      });
      expect(preferredCalls).toEqual([FIDE_DEFAULT_PORT]);
      expect(config.port).toBe(48123);
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
  );
});

describe("fide CLI output rebranding", () => {
  it("rebrands upstream T3 copy and mapped env vars while preserving unmapped env vars, paths, and URLs", () => {
    expect(
      rebrandCliText(
        [
          "Run T3 Code in this terminal. To use it from your other devices, run `t3 up`.",
          "T3 Code server is ready.",
          "  Service        installed for another T3 home · /home/ubuntu/.t3",
          "  T3 Connect     on · your T3 account",
          "  t3 status --json",
          "  installed · t3@0.1.11",
          "Equivalent to T3CODE_HOME, T3CODE_PORT, T3CODE_HOST=0.0.0.0, T3CODE_LAN, and T3CODE_BOOTSTRAP_FD.",
          "Manage T3's headless browser. Download a newer t3 or Remove t3 from this machine.",
          "The T3 relay client is required for T3 Connect. Download and install version 2026.10.4?",
          "Start T3 to provision the link. \u001b[31mT3 Connect\u001b[0m is ready.",
        ].join("\n"),
      ),
    ).toBe(
      [
        "Run Fide in this terminal. To use it from your other devices, run `fide up`.",
        "Fide server is ready.",
        "  Service        installed for another Fide home · /home/ubuntu/.t3",
        "  Fide           on · your Fide account",
        "  fide status --json",
        "  installed · fide@0.1.11",
        "Equivalent to FIDE_HOME, FIDE_PORT, FIDE_HOST=0.0.0.0, FIDE_LAN, and T3CODE_BOOTSTRAP_FD.",
        "Manage Fide's headless browser. Download a newer fide or Remove fide from this machine.",
        "The Fide relay client is required for Fide. Download and install version 2026.10.4?",
        "Start Fide to provision the link. \u001b[31mFide\u001b[0m is ready.",
      ].join("\n"),
    );
  });

  it("rebrands updater, service, install, uninstall, connect, and help copy without mangling paths", () => {
    expect(
      rebrandCliText(
        [
          "t3 and its background service are already on 0.0.0-2026-11-29-2228-UTC (stable).",
          "t3 is already on 0.0.0-2026-11-29-2228-UTC (stable).",
          "Release channel to follow. Defaults to the channel this t3 was published on.",
          "'bad' is not an exact t3 version.",
          "Could not list t3 releases. Could not repoint the t3 launcher at /home/ubuntu/.fide/runtime/versions/0.1.0/t3.",
          "  Memory protection: on (t3 service protect)",
          "The T3 server on this machine did not answer; do not run T3 with sudo.",
          "Send feedback about T3 Code to the T3 team. The T3 tool name, t3 command such as `t3 thread send`.",
          "Only the standalone t3 can install itself. Use `curl -fsSL https://t3.codes/install.sh | sh`.",
          "Installed t3 0.1.0 at /home/ubuntu/.local/bin/fide. Another t3 is already at /usr/local/bin/fide.",
          "Install the t3 command? No answer, so t3 was not installed. Could not install t3: EACCES",
          "  This t3 runs from a Node script. Remove it (`npm uninstall -g t3`). Left /tmp/fide: it no longer runs this t3.",
          "Install: `curl -fsSL https://t3.codes/install.sh | T3CODE_VERSION=0.1.0 sh`, check `which -a t3` lists no older t3, then run `~/.local/bin/t3 service install`.",
          "downloading the t3 release archive; verifying the pinned t3 runtime; Update the t3 CLI.",
        ].join("\n"),
      ),
    ).toBe(
      [
        "fide and its background service are already on 0.0.0-2026-11-29-2228-UTC (stable).",
        "fide is already on 0.0.0-2026-11-29-2228-UTC (stable).",
        "Release channel to follow. Defaults to the channel this fide was published on.",
        "'bad' is not an exact fide version.",
        "Could not list fide releases. Could not repoint the fide launcher at /home/ubuntu/.fide/runtime/versions/0.1.0/t3.",
        "  Memory protection: on (fide service protect)",
        "The Fide server on this machine did not answer; do not run Fide with sudo.",
        "Send feedback about Fide to the Fide team. The Fide tool name, fide command such as `fide thread send`.",
        "Only the standalone fide can install itself. Use `curl -fsSL https://fide.work/install.sh | sh`.",
        "Installed fide 0.1.0 at /home/ubuntu/.local/bin/fide. Another fide is already at /usr/local/bin/fide.",
        "Install the fide command? No answer, so fide was not installed. Could not install fide: EACCES",
        "  This fide runs from a Node script. Remove it (`npm uninstall -g t3`). Left /tmp/fide: it no longer runs this fide.",
        "Install: `curl -fsSL https://fide.work/install.sh | FIDE_VERSION=0.1.0 sh`, check `which -a fide` lists no older fide, then run `~/.local/bin/fide service install`.",
        "downloading the fide release archive; verifying the pinned fide runtime; Update the fide CLI.",
      ].join("\n"),
    );
  });

  it.effect("rebrands uncaught CLI errors logged to stderr inside the branding layer", () =>
    Effect.gen(function* () {
      const logged: Array<string> = [];
      const capture = (...values: ReadonlyArray<unknown>) => {
        logged.push(values.map(String).join(" "));
      };
      const fakeConsole = Layer.effect(
        Console.Console,
        Effect.gen(function* () {
          const base = yield* Console.Console;
          return Object.assign(Object.create(base), {
            log: capture,
            error: capture,
            warn: capture,
            info: capture,
          }) as Console.Console;
        }),
      );
      const layer = fideCliBrandingLayer(["update"]).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, fakeConsole)),
      );

      // binCli logs a fatal failure this way before providing the branding layer.
      yield* Effect.fail(new CliUpdateError({ reason: "'bad' is not an exact t3 version." })).pipe(
        Effect.tapCause((cause) =>
          Effect.logError(cause).pipe(Effect.provideService(References.LogToStderr, true)),
        ),
        Effect.exit,
        Effect.provide(layer),
      );
      expect(logged.join("\n")).toContain("'bad' is not an exact fide version.");
      expect(logged.join("\n")).not.toContain("t3 version");
    }),
  );

  it("skips Console rebranding for --json and user-content subcommands", () => {
    expect(shouldRebrandConsoleOutput(["status"])).toBe(true);
    expect(shouldRebrandConsoleOutput(["connect", "login"])).toBe(true);
    expect(shouldRebrandConsoleOutput(["status", "--json"])).toBe(false);
    expect(shouldRebrandConsoleOutput(["thread", "read", "abc"])).toBe(false);
    expect(shouldRebrandConsoleOutput(["project", "list"])).toBe(false);
  });
});
