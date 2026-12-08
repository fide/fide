import {
  FideBuiltinToolsConfig,
  type FideBuiltinToolsPolicyLayer,
  type FideBuiltinToolsSetPolicyInput,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { toFideToolName } from "@t3tools/shared/fide/agentNames";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../../config.ts";

const recordVersion = 1;

export class BuiltinToolPolicyStoreError extends Schema.TaggedError<BuiltinToolPolicyStoreError>()(
  "BuiltinToolPolicyStoreError",
  {
    /** What is wrong and what to change. */
    problem: Schema.String,
  },
) {
  override get message(): string {
    return this.problem;
  }
}

const RecordFile = Schema.Struct({
  version: Schema.Literal(recordVersion),
  ...FideBuiltinToolsConfig.fields,
});
const decodeRecordFile = Schema.decodeUnknownEffect(Schema.fromJsonString(RecordFile));

const emptyConfig: FideBuiltinToolsConfig = { environment: {}, projects: {} };

/** Applies a patch to one layer: an omitted field stays, `null` removes it. */
export const patchPolicyLayer = (
  layer: FideBuiltinToolsPolicyLayer,
  patch: FideBuiltinToolsSetPolicyInput["patch"],
): FideBuiltinToolsPolicyLayer => {
  const enabled = patch.enabled === undefined ? layer.enabled : patch.enabled;
  const restrictToProject =
    patch.restrictToProject === undefined ? layer.restrictToProject : patch.restrictToProject;
  const disabledGroups =
    patch.disabledGroups === undefined
      ? layer.disabledGroups
      : patch.disabledGroups === null
        ? null
        : [...new Set(patch.disabledGroups)];
  const disabledTools =
    patch.disabledTools === undefined
      ? layer.disabledTools
      : patch.disabledTools === null
        ? null
        : [...new Set(patch.disabledTools.map(toFideToolName))];
  return {
    ...(enabled === null || enabled === undefined ? {} : { enabled }),
    ...(restrictToProject === null || restrictToProject === undefined ? {} : { restrictToProject }),
    ...(disabledGroups === null || disabledGroups === undefined ? {} : { disabledGroups }),
    ...(disabledTools === null || disabledTools === undefined ? {} : { disabledTools }),
  };
};

export class BuiltinToolPolicyStore extends Context.Service<
  BuiltinToolPolicyStore,
  {
    readonly get: () => Effect.Effect<FideBuiltinToolsConfig, BuiltinToolPolicyStoreError>;
    readonly set: (
      input: FideBuiltinToolsSetPolicyInput,
    ) => Effect.Effect<FideBuiltinToolsConfig, BuiltinToolPolicyStoreError>;
  }
>()("t3/fide/mcp/BuiltinToolPolicyStore") {
  static readonly layer = Layer.effect(
    BuiltinToolPolicyStore,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const io = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const file = path.join(config.stateDir, "fide", "core-mcp-tools.json");
      const lock = yield* Semaphore.make(1);
      // Read on every MCP request, so the decoded file is kept; this service is its only writer.
      let cache: FideBuiltinToolsConfig | undefined;

      const corrupt = (detail: string) =>
        new BuiltinToolPolicyStoreError({
          problem: `${file} ${detail}. Fix or delete the file; deleting it turns every built-in tool group back on and lifts every project restriction.`,
        });

      const load = Effect.gen(function* () {
        if (cache !== undefined) return cache;
        const present = yield* fs
          .exists(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be inspected (${cause.message})`)));
        if (!present) {
          cache = emptyConfig;
          return cache;
        }
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => corrupt(`cannot be read (${cause.message})`)));
        const { version: _version, ...decoded } = yield* decodeRecordFile(text).pipe(
          Effect.mapError((cause) =>
            corrupt(`is not a valid built-in tool policy (${cause.message})`),
          ),
        );
        cache = decoded;
        return cache;
      });

      const save = (next: FideBuiltinToolsConfig) =>
        writeFileStringAtomically({
          filePath: file,
          contents: `${JSON.stringify({ version: recordVersion, ...next }, null, 2)}\n`,
        }).pipe(
          Effect.provide(io),
          Effect.mapError(
            (cause) =>
              new BuiltinToolPolicyStoreError({
                problem: `${file} could not be written (${cause.message}); check that the folder is writable.`,
              }),
          ),
        );

      return BuiltinToolPolicyStore.of({
        get: Effect.fn("BuiltinToolPolicyStore.get")(function* () {
          return yield* lock.withPermits(1)(load);
        }),
        set: Effect.fn("BuiltinToolPolicyStore.set")(function* ({ projectId, patch }) {
          return yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* load;
              let next: FideBuiltinToolsConfig;
              if (projectId === undefined) {
                next = { ...current, environment: patchPolicyLayer(current.environment, patch) };
              } else {
                const layer = patchPolicyLayer(current.projects[projectId] ?? {}, patch);
                const { [projectId]: _previous, ...others } = current.projects;
                next = {
                  ...current,
                  projects:
                    Object.keys(layer).length === 0 ? others : { ...others, [projectId]: layer },
                };
              }
              yield* save(next);
              cache = next;
              return next;
            }),
          );
        }),
      });
    }),
  );
}
