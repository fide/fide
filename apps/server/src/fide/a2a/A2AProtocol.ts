/**
 * A2A v1.0 JSON-RPC wire types from `specification/a2a.proto` (github.com/a2aproject/A2A), in
 * ProtoJSON form: camelCase fields, `SCREAMING_SNAKE_CASE` enums. Unknown request fields are
 * ignored on decode, as ProtoJSON parsers do.
 */
import * as Schema from "effect/Schema";
import { HttpServerResponse } from "effect/http";

export const A2A_PROTOCOL_VERSION = "1.0";
export const A2A_VERSION_HEADER = "a2a-version";
/** Domain of Fide's own `google.rpc.ErrorInfo` reasons; the spec's reasons use `a2a-protocol.org`. */
export const FIDE_ERROR_DOMAIN = "fide.work";

export const A2A_METHODS = [
  "SendMessage",
  "SendStreamingMessage",
  "GetTask",
  "ListTasks",
  "CancelTask",
  "SubscribeToTask",
] as const;
export type A2AMethod = (typeof A2A_METHODS)[number];

export const isA2AMethod = (method: string): method is A2AMethod =>
  (A2A_METHODS as ReadonlyArray<string>).includes(method);

export const Role = Schema.Literals(["ROLE_UNSPECIFIED", "ROLE_USER", "ROLE_AGENT"]);
export type Role = typeof Role.Type;

export const TaskState = Schema.Literals([
  "TASK_STATE_UNSPECIFIED",
  "TASK_STATE_SUBMITTED",
  "TASK_STATE_WORKING",
  "TASK_STATE_COMPLETED",
  "TASK_STATE_FAILED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_INPUT_REQUIRED",
  "TASK_STATE_REJECTED",
  "TASK_STATE_AUTH_REQUIRED",
]);
export type TaskState = typeof TaskState.Type;

const Metadata = Schema.Record(Schema.String, Schema.Unknown);

/** `Part` carries exactly one of `text`, `raw`, `url`, or `data` (a proto `oneof`). */
export const Part = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  /** base64 bytes. */
  raw: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.Unknown),
  metadata: Schema.optionalKey(Metadata),
  filename: Schema.optionalKey(Schema.String),
  mediaType: Schema.optionalKey(Schema.String),
});
export type Part = typeof Part.Type;

export const Message = Schema.Struct({
  messageId: Schema.String,
  contextId: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  role: Role,
  parts: Schema.Array(Part),
  metadata: Schema.optionalKey(Metadata),
  extensions: Schema.optionalKey(Schema.Array(Schema.String)),
  referenceTaskIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Message = typeof Message.Type;

export const TaskStatus = Schema.Struct({
  state: TaskState,
  message: Schema.optionalKey(Message),
  /** RFC 3339 timestamp. */
  timestamp: Schema.optionalKey(Schema.String),
});
export type TaskStatus = typeof TaskStatus.Type;

export const Artifact = Schema.Struct({
  artifactId: Schema.String,
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  parts: Schema.Array(Part),
  metadata: Schema.optionalKey(Metadata),
  extensions: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Artifact = typeof Artifact.Type;

export const Task = Schema.Struct({
  id: Schema.String,
  contextId: Schema.String,
  status: TaskStatus,
  artifacts: Schema.optionalKey(Schema.Array(Artifact)),
  history: Schema.optionalKey(Schema.Array(Message)),
  metadata: Schema.optionalKey(Metadata),
});
export type Task = typeof Task.Type;

/** v1.0 removed `final`; the server closes the stream after a terminal state instead. */
export const TaskStatusUpdateEvent = Schema.Struct({
  taskId: Schema.String,
  contextId: Schema.String,
  status: TaskStatus,
  metadata: Schema.optionalKey(Metadata),
});
export type TaskStatusUpdateEvent = typeof TaskStatusUpdateEvent.Type;

export const TaskArtifactUpdateEvent = Schema.Struct({
  taskId: Schema.String,
  contextId: Schema.String,
  artifact: Artifact,
  append: Schema.optionalKey(Schema.Boolean),
  lastChunk: Schema.optionalKey(Schema.Boolean),
  metadata: Schema.optionalKey(Metadata),
});
export type TaskArtifactUpdateEvent = typeof TaskArtifactUpdateEvent.Type;

/** One SSE frame; exactly one member is set. */
export type StreamResponse =
  | { readonly task: Task }
  | { readonly message: Message }
  | { readonly statusUpdate: TaskStatusUpdateEvent }
  | { readonly artifactUpdate: TaskArtifactUpdateEvent };

export const SendMessageConfiguration = Schema.Struct({
  acceptedOutputModes: Schema.optionalKey(Schema.Array(Schema.String)),
  historyLength: Schema.optionalKey(Schema.Number),
  /** v1.0's replacement for 0.3's `blocking: false`. */
  returnImmediately: Schema.optionalKey(Schema.Boolean),
});

export const SendMessageRequest = Schema.Struct({
  tenant: Schema.optionalKey(Schema.String),
  message: Message,
  configuration: Schema.optionalKey(SendMessageConfiguration),
  metadata: Schema.optionalKey(Metadata),
});
export type SendMessageRequest = typeof SendMessageRequest.Type;

export type SendMessageResponse = { readonly task: Task } | { readonly message: Message };

export const GetTaskRequest = Schema.Struct({
  tenant: Schema.optionalKey(Schema.String),
  id: Schema.String,
  historyLength: Schema.optionalKey(Schema.Number),
});
export type GetTaskRequest = typeof GetTaskRequest.Type;

export const ListTasksRequest = Schema.Struct({
  tenant: Schema.optionalKey(Schema.String),
  contextId: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(TaskState),
  pageSize: Schema.optionalKey(Schema.Number),
  pageToken: Schema.optionalKey(Schema.String),
  historyLength: Schema.optionalKey(Schema.Number),
  statusTimestampAfter: Schema.optionalKey(Schema.String),
  includeArtifacts: Schema.optionalKey(Schema.Boolean),
});
export type ListTasksRequest = typeof ListTasksRequest.Type;

export interface ListTasksResponse {
  readonly tasks: ReadonlyArray<Task>;
  /** Empty on the last page. */
  readonly nextPageToken: string;
  readonly pageSize: number;
  readonly totalSize: number;
}

export const CancelTaskRequest = Schema.Struct({
  tenant: Schema.optionalKey(Schema.String),
  id: Schema.String,
  metadata: Schema.optionalKey(Metadata),
});
export type CancelTaskRequest = typeof CancelTaskRequest.Type;

export const SubscribeToTaskRequest = Schema.Struct({
  tenant: Schema.optionalKey(Schema.String),
  id: Schema.String,
});
export type SubscribeToTaskRequest = typeof SubscribeToTaskRequest.Type;

export interface AgentInterface {
  readonly url: string;
  readonly protocolBinding: "JSONRPC";
  readonly protocolVersion: typeof A2A_PROTOCOL_VERSION;
}

export type SecurityScheme =
  | {
      readonly apiKeySecurityScheme: {
        readonly description?: string;
        readonly location: "header" | "query" | "cookie";
        readonly name: string;
      };
    }
  | {
      readonly httpAuthSecurityScheme: {
        readonly description?: string;
        readonly scheme: string;
        readonly bearerFormat?: string;
      };
    }
  | {
      readonly oauth2SecurityScheme: {
        readonly description?: string;
        readonly flows: {
          readonly authorizationCode: {
            readonly authorizationUrl: string;
            readonly tokenUrl: string;
            readonly scopes: Readonly<Record<string, string>>;
            readonly pkceRequired: boolean;
          };
        };
        readonly oauth2MetadataUrl?: string;
      };
    };

/** Schemes in one requirement are all needed; separate requirements are alternatives. */
export interface SecurityRequirement {
  readonly schemes: Readonly<Record<string, { readonly list: ReadonlyArray<string> }>>;
}

export interface AgentSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: ReadonlyArray<string>;
  readonly inputModes?: ReadonlyArray<string>;
  readonly outputModes?: ReadonlyArray<string>;
}

export interface AgentCard {
  readonly name: string;
  readonly description: string;
  readonly supportedInterfaces: ReadonlyArray<AgentInterface>;
  readonly provider?: { readonly url: string; readonly organization: string };
  readonly version: string;
  readonly capabilities: {
    readonly streaming: boolean;
    readonly pushNotifications: boolean;
    readonly extendedAgentCard: boolean;
  };
  readonly securitySchemes: Readonly<Record<string, SecurityScheme>>;
  readonly securityRequirements: ReadonlyArray<SecurityRequirement>;
  readonly defaultInputModes: ReadonlyArray<string>;
  readonly defaultOutputModes: ReadonlyArray<string>;
  readonly skills: ReadonlyArray<AgentSkill>;
}

export const JsonRpcId = Schema.Union([Schema.String, Schema.Number, Schema.Null]);
export type JsonRpcId = typeof JsonRpcId.Type;

export const JsonRpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: JsonRpcId,
  method: Schema.String,
  params: Schema.optionalKey(Schema.Unknown),
});
export type JsonRpcRequest = typeof JsonRpcRequest.Type;

export const A2A_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  taskNotFound: -32001,
  taskNotCancelable: -32002,
  pushNotificationNotSupported: -32003,
  unsupportedOperation: -32004,
  contentTypeNotSupported: -32005,
  invalidAgentResponse: -32006,
  extendedAgentCardNotConfigured: -32007,
  extensionSupportRequired: -32008,
  versionNotSupported: -32009,
} as const;

/** A `google.rpc.ErrorInfo` detail, as A2A v1.0 carries it in `error.data`. */
export interface ErrorInfo {
  readonly "@type": "type.googleapis.com/google.rpc.ErrorInfo";
  readonly reason: string;
  readonly domain: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export const errorInfo = (input: {
  readonly reason: string;
  readonly domain?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}): ErrorInfo => ({
  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
  reason: input.reason,
  domain: input.domain ?? FIDE_ERROR_DOMAIN,
  ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
});

export interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: ReadonlyArray<ErrorInfo>;
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly error: JsonRpcError;
}

export interface JsonRpcSuccessResponse<A> {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result: A;
}

export const jsonRpcError = (id: JsonRpcId, error: JsonRpcError): JsonRpcErrorResponse => ({
  jsonrpc: "2.0",
  id,
  error,
});

export const jsonRpcResult = <A>(id: JsonRpcId, result: A): JsonRpcSuccessResponse<A> => ({
  jsonrpc: "2.0",
  id,
  result,
});

const NO_STORE = { "cache-control": "no-store" } as const;

/** JSON-RPC results and errors travel as HTTP 200, per JSON-RPC over HTTP. */
export const rpcResultResponse = <A>(id: JsonRpcId, result: A) =>
  HttpServerResponse.jsonUnsafe(jsonRpcResult(id, result), { status: 200, headers: NO_STORE });

export const rpcErrorResponse = (id: JsonRpcId, error: JsonRpcError) =>
  HttpServerResponse.jsonUnsafe(jsonRpcError(id, error), { status: 200, headers: NO_STORE });
