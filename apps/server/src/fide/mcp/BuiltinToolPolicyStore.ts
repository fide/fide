import {
  FideBuiltinToolsPolicyLayer,
  type FideBuiltinToolsConfig,
  type FideBuiltinToolsSetPolicyInput,
  ProjectId,
} from "@t3tools/contracts";
import { toFideToolName } from "@t3tools/shared/fide/agentNames";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import * as FideDatabase from "../persistence/FideDatabase.ts";

const environmentScopeKey = "environment";
const projectScopePrefix = "project:";
const projectScopeKey = (projectId: ProjectId) => `${projectScopePrefix}${projectId}` as const;
const ScopeKey = Schema.Union([
  Schema.Literal(environmentScopeKey),
  Schema.TemplateLiteral([projectScopePrefix, Schema.toType(ProjectId)]),
]);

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

const PolicyRow = Schema.Struct({
  scope_key: ScopeKey,
  policy_json: Schema.fromJsonString(FideBuiltinToolsPolicyLayer),
});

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
      const { sql } = yield* FideDatabase.FideDatabase;

      const db = <A, R>(
        effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>,
      ): Effect.Effect<A, BuiltinToolPolicyStoreError, R> =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new BuiltinToolPolicyStoreError({
                problem: Schema.isSchemaError(cause)
                  ? `A built-in tool policy in Fide's database (fide/state.sqlite) is malformed (${cause.message}). Fix or delete that builtin_tool_policies row; deleting it turns every built-in tool group back on and lifts that restriction.`
                  : `Fide's database (fide/state.sqlite) could not be used for built-in tool policies (${cause.message}).`,
              }),
          ),
        );

      const listPolicies = SqlSchema.findAll({
        Request: Schema.Void,
        Result: PolicyRow,
        execute: () => sql`SELECT scope_key, policy_json FROM builtin_tool_policies`,
      });
      const findPolicy = SqlSchema.findOneOption({
        Request: ScopeKey,
        Result: PolicyRow,
        execute: (scopeKey) =>
          sql`SELECT scope_key, policy_json FROM builtin_tool_policies WHERE scope_key = ${scopeKey}`,
      });
      const upsertPolicy = SqlSchema.void({
        Request: PolicyRow,
        execute: ({ scope_key, policy_json }) => sql`
          INSERT INTO builtin_tool_policies (scope_key, policy_json)
          VALUES (${scope_key}, ${policy_json})
          ON CONFLICT(scope_key) DO UPDATE SET policy_json = excluded.policy_json
        `,
      });
      const deletePolicy = SqlSchema.void({
        Request: ScopeKey,
        execute: (scopeKey) => sql`DELETE FROM builtin_tool_policies WHERE scope_key = ${scopeKey}`,
      });

      const load = Effect.map(listPolicies(), (rows): FideBuiltinToolsConfig => {
        let environment: FideBuiltinToolsPolicyLayer = {};
        const projectEntries: Array<readonly [ProjectId, FideBuiltinToolsPolicyLayer]> = [];
        for (const row of rows) {
          if (row.scope_key === environmentScopeKey) environment = row.policy_json;
          else
            projectEntries.push([
              ProjectId.make(row.scope_key.slice(projectScopePrefix.length)),
              row.policy_json,
            ]);
        }
        const projects = Object.fromEntries(projectEntries);
        return { environment, projects };
      });

      return BuiltinToolPolicyStore.of({
        get: Effect.fn("BuiltinToolPolicyStore.get")(function* () {
          return yield* db(load);
        }),
        set: Effect.fn("BuiltinToolPolicyStore.set")(function* ({ projectId, patch }) {
          return yield* db(
            sql.withTransaction(
              Effect.gen(function* () {
                const scopeKey =
                  projectId === undefined ? environmentScopeKey : projectScopeKey(projectId);
                const current = yield* findPolicy(scopeKey);
                const layer = patchPolicyLayer(
                  current._tag === "Some" ? current.value.policy_json : {},
                  patch,
                );
                if (Object.keys(layer).length === 0) {
                  yield* deletePolicy(scopeKey);
                } else {
                  yield* upsertPolicy({ scope_key: scopeKey, policy_json: layer });
                }
                return yield* load;
              }),
            ),
          );
        }),
      });
    }),
  );
}
