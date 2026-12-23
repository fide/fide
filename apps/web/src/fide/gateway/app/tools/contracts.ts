// Adapted from Executor’s dashboard. See ../LICENSE.
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
const JsonObject = Schema.Record(Schema.String, Schema.Json);
const FormEnumOption = Schema.Struct({ const: Schema.String, title: Schema.String });

/** A field an app may put in a form, as the app protocol takes it. */
const FormField = Schema.Union([
  Schema.Union([
    McpSchema.LegacyTitledEnum,
    Schema.Union([
      McpSchema.UntitledSingleSelectEnum,
      Schema.Struct({
        type: Schema.Literal("string"),
        title: McpSchema.optional(Schema.String),
        description: McpSchema.optional(Schema.String),
        oneOf: Schema.Array(FormEnumOption),
        default: McpSchema.optional(Schema.String),
      }),
    ]),
    Schema.Union([
      McpSchema.UntitledMultiSelectEnum,
      Schema.Struct({
        type: Schema.Literal("array"),
        title: McpSchema.optional(Schema.String),
        description: McpSchema.optional(Schema.String),
        minItems: McpSchema.optional(Schema.Int),
        maxItems: McpSchema.optional(Schema.Int),
        items: Schema.Struct({ anyOf: Schema.Array(FormEnumOption) }),
        default: McpSchema.optional(Schema.Array(Schema.String)),
      }),
    ]),
  ]),
  McpSchema.ElicitationString,
  McpSchema.ElicitationNumber,
  McpSchema.ElicitationBoolean,
]);

/** A form's requested schema, as the app protocol takes it. */
const RequestedSchema = Schema.Struct({
  $schema: McpSchema.optional(Schema.String),
  type: Schema.Literal("object"),
  properties: Schema.Record(Schema.String, FormField),
  required: McpSchema.optional(Schema.Array(Schema.String)),
});

/** Plain-data form request derived from the pinned MCP protocol schema. */
export const FormElicitation = Schema.Struct({
  ...McpSchema.ElicitRequestFormParams.fields,
  mode: Schema.Literal("form"),
  requestedSchema: Schema.toEncoded(RequestedSchema),
  _meta: Schema.optional(JsonObject),
});
export type FormElicitation = typeof FormElicitation.Type;

/** MCP accept/decline/cancel response, without imposing a client or transport on app code. */
export const ElicitationResponse = Schema.Union([
  Schema.Struct({ ...McpSchema.ElicitAcceptResult.fields, _meta: Schema.optional(JsonObject) }),
  Schema.Struct({ ...McpSchema.ElicitDeclineResult.fields, _meta: Schema.optional(JsonObject) }),
]);
export type ElicitationResponse = typeof ElicitationResponse.Type;

const shared = {
  requestId: Schema.NonEmptyString,
  expiresAt: Schema.Number,
  elicitation: FormElicitation,
};
const pending = Schema.Union([
  Schema.Struct({
    ...shared,
    status: Schema.Literal("approval-required"),
    invocation: Schema.Struct({ tool: Schema.String, input: Schema.Json }),
  }),
  Schema.Struct({
    ...shared,
    status: Schema.Literal("input-required"),
    tool: Schema.Struct({ tool: Schema.String }),
  }),
]);
export type PendingInteraction = typeof pending.Type;
export const approvalView = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("pending"),
    request: pending,
    appName: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ status: Schema.Literals(["answered", "unavailable"]) }),
]);
const reference = Schema.optionalKey(Schema.NonEmptyString);
export const toolRun = Schema.Union([
  Schema.Struct({ status: Schema.Literal("completed"), value: Schema.Json, reference }),
  Schema.Struct({ status: Schema.Literal("approval-required"), requestId: Schema.NonEmptyString }),
]);
const resume = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("completed"),
    value: Schema.Json,
    toolError: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    reason: Schema.Literals(["expired", "context-changed", "execution-failed"]),
    context: Schema.optionalKey(Schema.Literal("unconfirmed")),
  }),
  ...(["denied", "cancelled", "already-consumed"] as const).map((status) =>
    Schema.Struct({ status: Schema.Literal(status) }),
  ),
]);
export const toolAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("answered"), result: resume, reference }),
  Schema.Struct({ status: Schema.Literal("unavailable"), reference }),
]);
export type ToolAnswer = typeof toolAnswer.Type;
