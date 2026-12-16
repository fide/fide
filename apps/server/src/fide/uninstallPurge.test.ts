import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { afterEach, expect, vi } from "vite-plus/test";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import { uninstallCommand } from "../cli/uninstall.ts";

afterEach(() => vi.restoreAllMocks());

const unsupportedBootService = Layer.succeed(
  BootService.BootService,
  BootService.BootService.of({
    status: Effect.succeed({
      supported: false,
      installed: false,
      current: false,
      unitPath: "",
      logPath: "",
    }),
    withStopped: (operation) => operation,
    restart: Effect.die("unexpected restart"),
    install: () => Effect.die("unexpected install"),
    uninstall: Effect.die("unexpected uninstall"),
  }),
);

const runPosixUninstall = (
  args: ReadonlyArray<string>,
  home: string | undefined,
  environment: Readonly<Record<string, string | undefined>> = { HOME: home },
) =>
  Command.runWith(uninstallCommand, { version: packageJson.version })(args).pipe(
    Effect.result,
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.IsExecutable, false),
    Effect.provide(
      Layer.mergeAll(
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
        FetchHttpClient.layer,
        Layer.fresh(TestConsole.layer),
      ),
    ),
  );

it.live("--purge deletes the whole home, and --yes alone keeps userdata", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    vi.spyOn(BootService, "layer").mockReturnValue(unsupportedBootService);
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-home-" });
    const baseDir = path.join(home, ".fide");
    yield* fs.makeDirectory(path.join(baseDir, "runtime", "versions"), { recursive: true });
    yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });
    yield* fs.writeFileString(path.join(baseDir, "userdata", "state.sqlite"), "");

    const kept = yield* runPosixUninstall(["--base-dir", baseDir, "--yes"], home);
    expect(kept._tag).toBe("Success");
    expect(yield* fs.exists(path.join(baseDir, "runtime"))).toBe(false);
    expect(yield* fs.exists(path.join(baseDir, "userdata", "state.sqlite"))).toBe(true);

    const purged = yield* runPosixUninstall(["--base-dir", baseDir, "--yes", "--purge"], home);
    expect(purged._tag).toBe("Success");
    expect(yield* fs.exists(baseDir)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
);

it.live("--purge refuses a home that is, or contains, the user's home folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    vi.spyOn(BootService, "layer").mockReturnValue(unsupportedBootService);
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-guard-" });
    const home = path.join(parent, "me");
    yield* fs.makeDirectory(path.join(home, "runtime"), { recursive: true });

    for (const baseDir of [home, parent]) {
      const result = yield* runPosixUninstall(["--base-dir", baseDir, "--yes", "--purge"], home);
      expect(result._tag).toBe("Failure");
    }
    expect(yield* fs.exists(path.join(home, "runtime"))).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
);

it.live("--purge refuses a home reached through a symlink to the user's home folder", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    vi.spyOn(BootService, "layer").mockReturnValue(unsupportedBootService);
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-link-" });
    const home = path.join(parent, "me");
    yield* fs.makeDirectory(path.join(home, "runtime"), { recursive: true });
    yield* fs.symlink(home, path.join(parent, "alias"));
    // A not-yet-existing child of a symlinked parent must resolve through that parent too.
    yield* fs.symlink(parent, path.join(parent, "up"));

    for (const baseDir of [path.join(parent, "alias"), path.join(parent, "up", "missing", "..")]) {
      const result = yield* runPosixUninstall(["--base-dir", baseDir, "--yes", "--purge"], home);
      expect(result._tag).toBe("Failure");
    }
    expect(yield* fs.exists(path.join(home, "runtime"))).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
);

it.live("--purge refuses a user home through a symlinked $HOME", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    vi.spyOn(BootService, "layer").mockReturnValue(unsupportedBootService);
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-homelink-" });
    const home = path.join(parent, "me");
    yield* fs.makeDirectory(path.join(home, "runtime"), { recursive: true });
    yield* fs.symlink(home, path.join(parent, "alias"));

    const result = yield* runPosixUninstall(
      ["--base-dir", home, "--yes", "--purge"],
      path.join(parent, "alias"),
    );
    expect(result._tag).toBe("Failure");
    expect(yield* fs.exists(path.join(home, "runtime"))).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
);

it.live("--purge compares whole path components, so '..foo' is a name, not a parent", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    vi.spyOn(BootService, "layer").mockReturnValue(unsupportedBootService);
    const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-dots-" });

    // A user home inside the T3 home, under a directory whose name starts with "..".
    const base = path.join(parent, "base");
    const insideHome = path.join(base, "..foo");
    yield* fs.makeDirectory(path.join(insideHome, "keep"), { recursive: true });
    const refused = yield* runPosixUninstall(["--base-dir", base, "--yes", "--purge"], insideHome);
    expect(refused._tag).toBe("Failure");
    expect(yield* fs.exists(path.join(insideHome, "keep"))).toBe(true);

    // A T3 home named "..foo" beside the user's home is not the user's home.
    const home = path.join(parent, "me");
    const sibling = path.join(parent, "..foo");
    yield* fs.makeDirectory(home, { recursive: true });
    yield* fs.makeDirectory(path.join(sibling, "userdata"), { recursive: true });
    const purged = yield* runPosixUninstall(["--base-dir", sibling, "--yes", "--purge"], home);
    expect(purged._tag).toBe("Success");
    expect(yield* fs.exists(sibling)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
);

it.live("--purge fails loudly when $HOME is unset", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    vi.spyOn(BootService, "layer").mockReturnValue(unsupportedBootService);
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-uninstall-nohome-" });
    yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });

    for (const environment of [{}, { HOME: "  " }]) {
      const result = yield* runPosixUninstall(
        ["--base-dir", baseDir, "--yes", "--purge"],
        undefined,
        environment,
      );
      expect(result._tag).toBe("Failure");
    }
    expect(yield* fs.exists(path.join(baseDir, "userdata"))).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer))),
);
