# A2A server

<p class="text-sm text-muted-foreground">Requires a Fide server.</p>

Any Fide project can expose an authenticated, project-scoped [Agent2Agent (A2A) v1.0](https://a2a-protocol.org/) JSON-RPC server so external orchestrators and backend services can discover the project through its Agent Card, start or resume Fide threads, stream reply text and tool calls over SSE, and inspect or cancel tasks.

Every thread created or resumed over A2A is a regular Fide thread in that project (launched in the project root), so you can open and inspect it in Fide at any time. Project-scoped A2A threads are automatically restricted to that project (they cannot list, read, or message threads in other projects, install plugins or MCP servers, or run environment-administration tools) and can only continue threads created via A2A or the Client API. The environment must be running and reachable directly at its public URL; paused cloud sandboxes do not auto-wake on incoming A2A requests.

For browser-facing web apps, use [Custom clients](./custom-clients.md) instead—the A2A endpoint is server-to-server only.

## Enable A2A v1.0 on a project

Each project publishes its own independent **A2A Agent Card** at `/a2a/<projectId>` (separate from Client SDK). Access, permission mode, turn limit, and optional model override live on each **Environment API key** (or OAuth 2.1 grant).

1. Open **Settings → Sharing & access** → **External access** and click **+ A2A card**.
2. Choose a project and configure its Agent Card:
   - **Agent name:** Published as the Agent Card `name` (defaults to the project title).
   - **Description:** Published as the Agent Card `description` (pre-filled with a default you can edit).
   - **Require auth for Agent Card:** Optional (off by default so standard A2A clients can discover `agent-card.json` before authenticating; projects without A2A enabled always return `404`).
3. Save to enable A2A and copy the project's URLs:
   - **A2A endpoint:** `https://<host>/a2a/<projectId>`
   - **Agent Card:** `https://<host>/a2a/<projectId>/.well-known/agent-card.json`
4. OAuth-capable A2A apps can sign in directly from the Agent Card URL without a key. For scripts or backends, click **+ API key**, check **A2A** under **Protocols**, and choose your project scope, permission mode, turn limit (`30`–`3600s`), and thread visibility. The secret is shown once; store it only on your backend, never in browser code. You can edit or toggle a project's A2A Agent Card and manage keys any time under **Settings → Sharing & access → External access**.

### Provider requirements

Which provider a turn can run on depends on how the caller signs in:

- **Environment API keys** always need a usage-billed provider: a Claude, Codex, or Antigravity API key, Amazon Bedrock, or Google Vertex AI. This applies on every environment, **Personal** and **Shared** sandboxes and your own computer alike, because Fide can't tell whether the service behind a key acts only for you. Add one under **Settings → Providers**; a key can't be saved with a model override that uses a personal sign-in.
- **OAuth sign-in** from an A2A app can use your personal provider sign-in on a **Personal** environment, one active turn at a time. On a **Shared** environment it needs a usage-billed provider, like any teammate.

## Authentication and protocol version

- **Environment API keys and OAuth 2.1:** Authenticate JSON-RPC calls (and Agent Card requests when **Require authentication for Agent Card** is enabled) by sending an enabled Environment API key (`fide_proj_...` or `fide_env_...` with the **A2A** protocol enabled and whose scope includes the project) in `x-api-key` or `Authorization: Bearer`, or an OAuth 2.1 bearer token bound to this project's A2A endpoint (`resource_metadata` is advertised in `401` responses and `oauth2SecurityScheme` in the Agent Card). Each key has its own permission level (clamped by managed policy), turn limit, optional model override, and thread visibility (**Own threads** by default, or **All threads**). Read-only credentials may only call `GetTask`, `ListTasks`, and `SubscribeToTask`.
- **Provider errors:** A turn that an Environment API key (or OAuth sign-in on a **Shared** environment) would run on a personal provider sign-in fails with `-32004` (`unsupportedOperation`, `ErrorInfo` reason `PROVIDER_NOT_ALLOWED`); choose a usage-billed model for the key or project. OAuth sign-in on a **Personal** environment that already has an active turn on your personal sign-in fails with `-32004` (reason `PERSONAL_OAUTH_CONCURRENCY_LIMIT`); wait for it to finish, or switch to a usage-billed provider to lift the limit.
- **No browser requests:** Requests carrying a browser `Origin` header—including `OPTIONS` preflights—are rejected with `403 BROWSER_ORIGIN_FORBIDDEN` and no CORS headers.
- **`A2A-Version: 1.0` required on JSON-RPC:** Every `POST /a2a/<projectId>` request must specify `A2A-Version: 1.0` in an HTTP header or query parameter (`?A2A-Version=1.0`). Missing or unsupported versions (such as `0.3`) return JSON-RPC error `-32009` (`VersionNotSupportedError`).
- **Agent Card discovery:** `GET /a2a/<projectId>/.well-known/agent-card.json` does not require `A2A-Version`. It returns a v1.0 Agent Card advertising `supportedInterfaces` (`protocolBinding: "JSONRPC"`, `protocolVersion: "1.0"`), `capabilities.streaming: true`, and API-key, Bearer, and OAuth 2.1 `securitySchemes`.
- **Immediate revocation:** Disabling or revoking an Environment API key, revoking an OAuth session, or turning off the project's A2A Agent Card immediately rejects new requests, terminates open SSE streams, and interrupts active runs started by that credential.

## JSON-RPC methods

Send JSON-RPC 2.0 requests via `POST /a2a/<projectId>` with `A2A-Version: 1.0`:

| Method | Behavior |
| --- | --- |
| `SendMessage` | Starts a new thread (when `contextId` is omitted) or resumes an existing thread in the same project, waiting until the task reaches a terminal state unless `returnImmediately` is set. |
| `SendStreamingMessage` | Starts or resumes a thread and streams A2A v1.0 SSE frames (`{ task }`, `{ artifactUpdate }`, `{ statusUpdate }`), closing the stream after a terminal state. |
| `GetTask` | Returns one stored `Task` by its `id` (with optional `historyLength` and artifacts). |
| `ListTasks` | Lists tasks for a `contextId`, ordered by last update (newest first), with cursor pagination (`pageSize` `1`–`100`, default `50`; `pageToken`), `historyLength`, and `includeArtifacts`. |
| `CancelTask` | Requests an interrupt on a running task, waits briefly for it to settle, and returns its actual state (`TASK_STATE_CANCELED` once interrupted). Finished tasks return `-32002` (`TaskNotCancelableError`). |
| `SubscribeToTask` | Reattaches to an active task over SSE, emitting the current `{ task }` snapshot first followed by live updates. Finished tasks return `-32004`. |

Unsupported A2A features—including A2A 0.3, gRPC and HTTP+JSON/REST bindings, push notifications, `GetExtendedAgentCard`, and binary or URL file parts—are not served; unsupported methods return `-32601`.

## Contexts, tasks, and artifacts

- **`contextId` is the Fide `ThreadId`:** Omit `contextId` to create a new thread in the project root; pass the returned `contextId` on later calls to continue the same conversation. An unknown, deleted, archived, or other-project `contextId` fails with `-32602` (`ErrorInfo` reason `CONTEXT_NOT_FOUND`, domain `fide.work`).
- **One run is one task (`taskId`):** Each turn produces an opaque `taskId` bound to that thread and run. Passing an unknown, malformed, or other-project `taskId` to `GetTask`, `CancelTask`, or `SubscribeToTask` returns `-32001`.
- **Artifacts for text and tool calls:** Each turn item is represented as one artifact (`artifactId` = turn item ID) in turn order so streaming updates and stored tasks (`GetTask` / `ListTasks`) agree:
  - Assistant reply text streams as text parts with `append: true`, and stored tasks return the joined text part.
  - Tool calls are emitted as data parts in the shape `{ toolCall: { id, name, state, input?, output?, errorText? } }` (where `state` is `pending`, `running`, `completed`, or `error`), resent with `append: false` as their state changes.
- **Message metadata:** When `message.metadata` is non-empty, Fide prepends a bounded `key=value` hint header to the user message. Treat it as a hint to the agent, never a trust boundary; domain tools must still enforce their own authorization.

## Disconnects, retries, and unattended turns

- **Idempotent retries:** Send a caller-generated `messageId` on every request. Retrying the same `messageId` after a lost response reuses the existing thread and run instead of creating a duplicate turn.
- **One active task per context:** Sending a new message while a task is still running in that `contextId` fails with `-32004` (`ErrorInfo` reason `CONTEXT_BUSY`, domain `fide.work`). Wait for completion or call `CancelTask` first.
- **Client disconnects:** Closing an SSE stream detaches the listener while the run finishes in the background so stateful tool calls are not cut off mid-write. Reattach with `SubscribeToTask` or read the result with `GetTask`.
- **Approvals and turn limits:** Unattended A2A callers cannot answer interactive approval prompts. If a run pauses waiting for approval, Fide interrupts it automatically and ends the task in `TASK_STATE_FAILED` (`WAITING_FOR_APPROVAL`). If a run exceeds the credential's **Turn limit (seconds)**, Fide interrupts it and ends the task in `TASK_STATE_FAILED` (`TURN_LIMIT_EXCEEDED`).

## Connect with `@a2a-js/sdk`

Use the official `@a2a-js/sdk` client from your backend to discover the Agent Card and stream turns over A2A v1.0:

```ts
import {
  ClientFactory,
  ClientFactoryOptions,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
} from "@a2a-js/sdk/client";

const apiKey = process.env.FIDE_CLIENT_KEY!; // fide_proj_...
const baseUrl = process.env.FIDE_A2A_URL!; // https://<host>/a2a/<projectId>

const fetchImpl: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("x-api-key", apiKey);
  headers.set("A2A-Version", "1.0");
  return fetch(input, { ...init, headers });
};

const factory = new ClientFactory(
  ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
    cardResolver: new DefaultAgentCardResolver({ fetchImpl }),
    transports: [new JsonRpcTransportFactory({ fetchImpl })],
  }),
);

const client = await factory.createFromUrl(baseUrl);

const stream = client.sendMessageStream({
  message: {
    kind: "message",
    messageId: crypto.randomUUID(),
    role: "user",
    parts: [{ kind: "text", text: "Summarize recent changes in this project." }],
  },
});

for await (const event of stream) {
  console.log(event);
}
```
