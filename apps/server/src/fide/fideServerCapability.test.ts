import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { setFideCliActiveForTest } from "./cli.ts";

const encodeDescriptor = Schema.encodeSync(ExecutionEnvironmentDescriptor);
const decodeDescriptor = Schema.decodeUnknownEffect(ExecutionEnvironmentDescriptor);

const readDescriptor = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fide-server-capability-" });
  return yield* Effect.gen(function* () {
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    return yield* serverEnvironment.getDescriptor;
  }).pipe(
    Effect.provide(
      ServerEnvironment.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerSettingsService.layerTest()),
        Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
      ),
    ),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("fideServer capability", (it) => {
  afterEach(() => {
    setFideCliActiveForTest(false);
  });

  it.effect("is advertised by a Fide server", () =>
    Effect.gen(function* () {
      setFideCliActiveForTest(true);
      const descriptor = yield* readDescriptor;
      expect(descriptor.capabilities.fideServer).toBe(true);
    }),
  );

  it.effect("is absent from a stock T3 server", () =>
    Effect.gen(function* () {
      const descriptor = yield* readDescriptor;
      expect("fideServer" in descriptor.capabilities).toBe(false);
    }),
  );

  it.effect("leaves a stock descriptor without the key decodable", () =>
    Effect.gen(function* () {
      const stock = yield* readDescriptor;
      const decoded = yield* decodeDescriptor(encodeDescriptor(stock));
      expect(decoded.capabilities.fideServer).toBeUndefined();
    }),
  );
});
