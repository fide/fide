// @effect-diagnostics nodeBuiltinImport:off -- A standalone Node script, not server code.
// Run by agentTextLeak.test.ts as `node --import <agentTextRegister.ts> agentTextProbe.ts`, so the
// upstream modules below load with the rewrite the server bundle gets. Prints the text an agent
// can be shown, as JSON on stdout.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type OrchestratorMcpDelegateTaskInput,
  PreviewAutomationControlInterruptedError,
  PreviewAutomationControlReason,
} from "@t3tools/contracts";
import {
  PULL_REQUEST_LINKING_INSTRUCTIONS,
  buildRuntimeInstructions,
  buildWorkspaceInstructions,
} from "@t3tools/provider-core/server/runtimeInstructions";
import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3CodeOrchestrationSections,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
  type T3AcpInstructionState,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- A stand-in registry, as in McpToolNames.test.ts.
import { McpSchema, McpServer, Tool } from "effect/ai";
import * as Context from "effect/Context";
import * as Option from "effect/Option";

import { advertisedJsonSchema } from "../mcp/advertisedJsonSchema.ts";
import { taskPrompt } from "../mcp/delegatedTaskModes.ts";
import { makeSideChatContext } from "../orchestration-v2/ContextHandoffService.ts";
import {
  combinePullRequestWatchWakes,
  pullRequestWatchEndMessage,
  pullRequestWatchMessage,
  type PullRequestWatchChange,
} from "../orchestration-v2/pullRequestWatch.ts";
import {
  restartCancelledBackgroundWorkNote,
  stoppedDelegatedTasksNote,
} from "../orchestration-v2/RestartBackgroundNote.ts";
import { outputInstructions } from "../orchestration-v2/runOutput.ts";
import { withFideToolNames } from "./McpToolNames.ts";

interface Sample {
  readonly source: string;
  readonly text: string;
}

// Test inputs for the builders: shapes the contracts accept, cast where only some fields are read.
const cast = <T>(value: unknown) => value as T;

const instructionSamples = (): ReadonlyArray<Sample> => {
  const states: ReadonlyArray<readonly [string, T3AcpInstructionState]> = [
    [
      "default, no MCP",
      {
        interactionMode: "default",
        hasT3Mcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    ],
    [
      "default",
      {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    ],
    [
      "plan, devices",
      {
        interactionMode: "plan",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
      },
    ],
    [
      "deferred proxy, devices",
      {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: true,
        toolExposure: "deferred-proxy",
      },
    ],
  ];
  const folders = {
    cwd: "/work/app",
    workspace: {
      folders: [{ name: "app", path: "/work/app", isGitRepository: true }],
    },
  };
  return [
    ...[true, false].map((native) => ({
      source: `t3CodeOrchestrationSections(${native})`,
      text: t3CodeOrchestrationSections(native).join("\n\n"),
    })),
    { source: "T3_CODE_ORCHESTRATION_INSTRUCTIONS", text: T3_CODE_ORCHESTRATION_INSTRUCTIONS },
    { source: "T3_CODE_BROWSER_TOOL_INSTRUCTIONS", text: T3_CODE_BROWSER_TOOL_INSTRUCTIONS },
    { source: "T3_CODE_DEVICE_TOOL_INSTRUCTIONS", text: T3_CODE_DEVICE_TOOL_INSTRUCTIONS },
    {
      source: "T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH",
      text: T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
    },
    ...states.map(([name, state]) => ({
      source: `t3AcpPromptWithInstructions(${name})`,
      text: t3AcpPromptWithInstructions({ prompt: "Fix the build.", state }),
    })),
    ...[
      [false, false, false],
      [true, false, false],
      [true, true, true],
    ].map(([hasT3Mcp, hasDeviceTools, hasBrowserTools]) => ({
      source: `t3OrchestrationPrompt(mcp ${hasT3Mcp}, devices ${hasDeviceTools}, browser ${hasBrowserTools})`,
      text: t3OrchestrationPrompt({
        prompt: "Fix the build.",
        hasT3Mcp: hasT3Mcp!,
        hasDeviceTools: hasDeviceTools!,
        hasBrowserTools: hasBrowserTools!,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Use the provider's own tools.",
      }),
    })),
    {
      source: "t3OrchestrationPrompt(devices only)",
      text: t3OrchestrationPrompt({
        prompt: "Fix the build.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
      }),
    },
    {
      source: "t3OrchestrationSystemPrompt",
      text: t3OrchestrationSystemPrompt(true, true, true) ?? "",
    },
    { source: "PULL_REQUEST_LINKING_INSTRUCTIONS", text: PULL_REQUEST_LINKING_INSTRUCTIONS },
    ...(["off", "on-request", "auto"] as const).map((agentFeedback) => ({
      source: `buildRuntimeInstructions(${agentFeedback})`,
      text: buildRuntimeInstructions({
        harness: "Claude Code",
        agentFeedback,
        model: "claude-sonnet-5-5",
        modelName: "Sonnet 5.5",
        reasoningEffort: "high",
        runtimePolicy: cast(folders),
      }),
    })),
    {
      source: "buildWorkspaceInstructions",
      text: buildWorkspaceInstructions(cast(folders)),
    },
  ];
};

const watchChanges: ReadonlyArray<PullRequestWatchChange> = [
  { kind: "checks-failed", failed: [cast({ name: "build", status: "failure", url: null })] },
  { kind: "checks-passed", count: 3, required: true },
  { kind: "checks-finished", passed: 2, failing: [cast({ name: "e2e", status: "failure" })] },
  { kind: "checks-awaiting-approval", checks: [cast({ name: "deploy", url: null })] },
  {
    kind: "remarks",
    remarks: [
      cast({ author: { login: "reviewer" }, path: "a.ts", body: "Please rename.", url: "" }),
    ],
  },
  { kind: "no-checks", minutes: 15 },
  { kind: "conflicting" },
  { kind: "needs-rebase" },
  { kind: "merge-queue-removed", reason: "checks failed" },
];

const messageSamples = (): ReadonlyArray<Sample> => {
  const watching = (changes: ReadonlyArray<PullRequestWatchChange>, exhausted: boolean) =>
    pullRequestWatchMessage({
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      baseBranch: "main",
      headSha: "0123456789abcdef",
      report: { changes, next: cast({}), exhausted },
    });
  const wake = watching(watchChanges, false);
  const end = (state: "merged" | "closed") =>
    pullRequestWatchEndMessage({
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      detail: cast({ state, baseBranch: "main", mergeCommitSha: "0123456789", mergedBy: null }),
    });
  const work = [cast({ kind: "command", label: "pnpm dev" })];
  return [
    { source: "pullRequestWatchMessage", text: wake.text },
    { source: "pullRequestWatchMessage(exhausted)", text: watching(watchChanges, true).text },
    { source: "pullRequestWatchEndMessage(merged)", text: end("merged").text },
    { source: "pullRequestWatchEndMessage(closed)", text: end("closed").text },
    {
      source: "combinePullRequestWatchWakes",
      text: combinePullRequestWatchWakes([wake, wake]).text,
    },
    {
      source: "restartCancelledBackgroundWorkNote(server_restart)",
      text: restartCancelledBackgroundWorkNote(cast(work), "server_restart"),
    },
    {
      source: "restartCancelledBackgroundWorkNote(provider_exit)",
      text: restartCancelledBackgroundWorkNote(cast(work), "provider_exit"),
    },
    {
      source: "stoppedDelegatedTasksNote",
      text: stoppedDelegatedTasksNote([cast({ id: "task-1", title: "Review", prompt: "Review" })]),
    },
    {
      source: "outputInstructions",
      text: outputInstructions({ type: "object", properties: { ok: { type: "boolean" } } }),
    },
    {
      source: "makeSideChatContext",
      text: makeSideChatContext({ parentThreadId: cast("thread-1"), digest: ["- Ran tests."] }),
    },
    {
      source: "taskPrompt",
      text: taskPrompt(
        cast<OrchestratorMcpDelegateTaskInput>({ role: "reviewer", task: "Check." }),
      ),
    },
  ];
};

interface ToolkitLike {
  readonly tools: Readonly<Record<string, Tool.Any>>;
}

// A toolkit is callable, so it is a function with a `tools` record.
const isToolkit = (value: unknown): value is ToolkitLike =>
  typeof value === "function" &&
  "tools" in value &&
  typeof value.tools === "object" &&
  value.tools !== null &&
  Object.values(value.tools).every(
    (tool) => typeof tool === "object" && tool !== null && "parametersSchema" in tool,
  );

// Every `tools.ts` under toolkits/, so a toolkit upstream adds is covered without edits here.
const toolkitTools = async (): Promise<ReadonlyArray<Tool.Any>> => {
  const root = NodePath.resolve(import.meta.dirname, "../mcp/toolkits");
  const tools = new Map<string, Tool.Any>();
  for (const entry of NodeFS.readdirSync(root, { withFileTypes: true })) {
    const file = NodePath.join(root, entry.name, "tools.ts");
    if (!entry.isDirectory() || !NodeFS.existsSync(file)) continue;
    const exports: Record<string, unknown> = await import(file);
    for (const value of Object.values(exports)) {
      if (!isToolkit(value)) continue;
      for (const tool of Object.values(value.tools)) tools.set(tool.name, tool);
    }
  }
  return [...tools.values()];
};

// Registers each tool through `withFideToolNames`, as `toolkitRegistration` does, and keeps what
// `tools/list` would show: the Fide registrations, not the hidden `t3_*` aliases.
const mcpToolSamples = async (): Promise<{
  readonly samples: ReadonlyArray<Sample>;
  readonly names: ReadonlyArray<string>;
  readonly aliases: ReadonlyArray<string>;
}> => {
  const added: Array<McpSchema.Tool> = [];
  const server = Layer.succeed(McpServer.McpServer)(
    cast<McpServer.McpServer["Service"]>({
      addTool: (options: { readonly tool: McpSchema.Tool }) =>
        Effect.sync(() => void added.push(options.tool)),
    }),
  );
  const tools = await toolkitTools();
  await Effect.runPromise(
    withFideToolNames(
      Effect.gen(function* () {
        const registry = yield* McpServer.McpServer;
        for (const tool of tools) {
          // oxlint-disable-next-line t3code/no-raw-mcp-registration -- A stand-in registry, not /mcp.
          yield* registry.addTool({
            tool: new McpSchema.Tool({
              name: tool.name,
              description: Tool.getDescription(tool),
              inputSchema: advertisedJsonSchema(tool),
              annotations: {
                ...Context.getOption(tool.annotations, Tool.Title).pipe(
                  Option.map((title) => ({ title })),
                  Option.getOrUndefined,
                ),
                readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
                destructiveHint: Context.get(tool.annotations, Tool.Destructive),
                idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
                openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
              },
            }),
            annotations: tool.annotations,
            handle: () => Effect.die("unused"),
          });
        }
      }),
    ).pipe(Effect.provide(server)),
  );
  const listed = added.filter((tool) => !tool.name.startsWith("t3_"));
  return {
    samples: listed.flatMap((tool) => [
      { source: `tool ${tool.name} title`, text: tool.title ?? "" },
      { source: `tool ${tool.name} description`, text: tool.description ?? "" },
      { source: `tool ${tool.name} annotations.title`, text: tool.annotations?.title ?? "" },
      { source: `tool ${tool.name} inputSchema`, text: JSON.stringify(tool.inputSchema) },
    ]),
    names: listed.map((tool) => tool.name),
    aliases: added.filter((tool) => tool.name.startsWith("t3_")).map((tool) => tool.name),
  };
};

// Browser tool errors reach the agent as text; `message` reads only these fields.
const browserErrorSamples = () =>
  PreviewAutomationControlReason.literals.map((reason) => {
    const error: PreviewAutomationControlInterruptedError = Object.assign(
      Object.create(PreviewAutomationControlInterruptedError.prototype),
      { reason, operation: "snapshot", clientId: "client" },
    );
    return { source: `browser control error ${reason}`, text: error.message };
  });

const mcp = await mcpToolSamples();
process.stdout.write(
  JSON.stringify({
    samples: [
      ...instructionSamples(),
      ...messageSamples(),
      ...browserErrorSamples(),
      ...mcp.samples,
    ],
    toolNames: mcp.names,
    aliasNames: mcp.aliases,
  }),
);
