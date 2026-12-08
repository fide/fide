import {
  FideBuiltinToolGroupId,
  type FideBuiltinToolDisplayGroupId,
  type FideBuiltinToolGroupInfo,
  type FideBuiltinToolsConfig,
  type FidePluginMcpTool,
  type ProjectId,
} from "@t3tools/contracts";
import { toFideToolName, toUpstreamToolName } from "@t3tools/shared/fide/agentNames";

import { fideBuiltInTools } from "../McpToolNames.ts";

/** Configurable groups, plus the groups upstream settings already switch. */
export type BuiltinToolGroup = FideBuiltinToolGroupId | "browser" | "device";

/**
 * - `always-allowed`: acts only on the caller's own thread or produces local output.
 * - `project-scoped`: can name another thread or project; the project boundary check must
 *   resolve the target and keep it inside the caller's project.
 * - `environment-only`: affects the whole environment; denied whenever the caller is project-scoped.
 */
export type BuiltinToolProjectSafety = "always-allowed" | "project-scoped" | "environment-only";

export interface BuiltinToolClassification {
  readonly group: BuiltinToolGroup;
  readonly projectSafety: BuiltinToolProjectSafety;
  /** Changes which tools agents get; external (A2A / Client SDK) threads may never call it. */
  readonly toolMutating: boolean;
}

const tool = (
  group: BuiltinToolGroup,
  projectSafety: BuiltinToolProjectSafety,
  toolMutating = false,
): BuiltinToolClassification => ({ group, projectSafety, toolMutating });

/**
 * Every built-in tool on `/mcp`, keyed by its registered name: upstream tools by their `t3_*`
 * name and Fide-only tools by their `fide_*` name. `BuiltinToolPolicy.test.ts` fails when a
 * registered tool is missing here.
 */
const CLASSIFICATIONS: Readonly<Record<string, BuiltinToolClassification>> = {
  // Core: discovery, messaging the user, and the caller's own turn.
  tool_search: tool("core", "always-allowed"),
  tool_call: tool("core", "always-allowed"),
  send_to_user: tool("core", "always-allowed"),
  request_secret: tool("core", "always-allowed"),
  orchestrator_capabilities: tool("core", "always-allowed"),
  t3_background_wait: tool("core", "always-allowed"),
  t3_submit_output: tool("core", "always-allowed"),
  t3_feedback: tool("core", "always-allowed"),
  t3_attachment_prepare_upload: tool("core", "always-allowed"),
  t3_attachment_discard: tool("core", "always-allowed"),
  fide_load_skill: tool("core", "always-allowed"),
  // Takes `environmentId`, which the project boundary refuses to forward.
  t3_environment_read: tool("core", "project-scoped"),

  // Threads & delegation.
  delegate_task: tool("threads", "project-scoped"),
  task_status: tool("threads", "project-scoped"),
  task_cancel: tool("threads", "project-scoped"),
  create_threads: tool("threads", "project-scoped"),
  t3_thread_list: tool("threads", "project-scoped"),
  t3_thread_read: tool("threads", "project-scoped"),
  t3_thread_update: tool("threads", "project-scoped"),
  t3_thread_send: tool("threads", "project-scoped"),
  t3_thread_send_attachments: tool("threads", "project-scoped"),
  t3_thread_wait: tool("threads", "project-scoped"),
  t3_thread_interrupt: tool("threads", "project-scoped"),
  t3_thread_force_stop: tool("threads", "project-scoped"),
  t3_thread_search: tool("threads", "project-scoped"),
  t3_thread_organize: tool("threads", "project-scoped"),
  t3_thread_group: tool("threads", "project-scoped"),
  t3_thread_configure: tool("threads", "project-scoped"),
  t3_thread_transfer: tool("threads", "project-scoped"),
  t3_thread_launch: tool("threads", "project-scoped"),
  t3_thread_import: tool("threads", "project-scoped"),
  t3_queue: tool("threads", "project-scoped"),
  t3_pending_request: tool("threads", "project-scoped"),
  t3_project_list: tool("threads", "project-scoped"),
  t3_project_read: tool("threads", "project-scoped"),
  t3_worktree_handoff: tool("threads", "project-scoped"),
  t3_worktree_status: tool("threads", "project-scoped"),
  t3_worktree_list: tool("threads", "project-scoped"),
  // Moves the thread to another environment, out of the project boundary.
  t3_thread_handoff: tool("threads", "environment-only"),

  // Source control & issues.
  list_issues: tool("sourceControl", "project-scoped"),
  read_issue: tool("sourceControl", "project-scoped"),
  create_issue: tool("sourceControl", "project-scoped"),
  comment_on_issue: tool("sourceControl", "project-scoped"),
  set_issue_state: tool("sourceControl", "project-scoped"),
  link_issue: tool("sourceControl", "project-scoped"),
  unlink_issue: tool("sourceControl", "project-scoped"),
  list_thread_issues: tool("sourceControl", "project-scoped"),
  link_pull_request: tool("sourceControl", "project-scoped"),
  link_pull_requests: tool("sourceControl", "project-scoped"),
  unlink_pull_request: tool("sourceControl", "project-scoped"),
  unlink_pull_requests: tool("sourceControl", "project-scoped"),
  list_thread_pull_requests: tool("sourceControl", "project-scoped"),
  watch_pull_request: tool("sourceControl", "project-scoped"),
  unwatch_pull_request: tool("sourceControl", "project-scoped"),
  write_pull_request_guides: tool("sourceControl", "project-scoped"),
  read_pull_request_guide: tool("sourceControl", "project-scoped"),
  pull_request_read: tool("sourceControl", "project-scoped"),
  pull_request_list: tool("sourceControl", "project-scoped"),
  pull_request_create: tool("sourceControl", "project-scoped"),
  pull_request_update: tool("sourceControl", "project-scoped"),
  pull_request_respond: tool("sourceControl", "project-scoped"),
  pull_request_review: tool("sourceControl", "project-scoped"),
  pull_request_merge: tool("sourceControl", "project-scoped"),
  ci_logs: tool("sourceControl", "project-scoped"),
  ci_rerun: tool("sourceControl", "project-scoped"),

  // HTML visuals.
  html_preview: tool("html", "always-allowed"),
  html_render: tool("html", "always-allowed"),

  // Schedules & workflows.
  schedule_task: tool("schedules", "project-scoped"),
  list_scheduled_tasks: tool("schedules", "project-scoped"),
  delete_scheduled_task: tool("schedules", "project-scoped"),
  run_scheduled_task_now: tool("schedules", "project-scoped"),
  // Workflow runs belong to the environment, not a project.
  t3_workflow: tool("schedules", "environment-only"),
  t3_workflow_stop: tool("schedules", "environment-only"),

  // Plugin management.
  fide_plugin_list: tool("plugins", "project-scoped"),
  fide_plugin_prepare: tool("plugins", "project-scoped"),
  fide_plugin_install: tool("plugins", "project-scoped", true),
  fide_plugin_set_enabled: tool("plugins", "project-scoped", true),
  // Removes the plugin from every project.
  fide_plugin_uninstall: tool("plugins", "environment-only", true),

  // Environment administration.
  t3_project_create: tool("environmentAdmin", "environment-only"),
  t3_project_update: tool("environmentAdmin", "environment-only"),
  t3_project_delete: tool("environmentAdmin", "environment-only"),
  t3_project_clone: tool("environmentAdmin", "environment-only"),
  t3_environment_preferences_update: tool("environmentAdmin", "environment-only"),
  t3_environment_links: tool("environmentAdmin", "environment-only"),
  t3_environment_link: tool("environmentAdmin", "environment-only"),
  t3_environment_unlink: tool("environmentAdmin", "environment-only"),
  t3_mcp_servers_read: tool("environmentAdmin", "environment-only"),
  t3_mcp_server_update: tool("environmentAdmin", "environment-only", true),
  t3_theme_read: tool("environmentAdmin", "environment-only"),
  t3_theme_set: tool("environmentAdmin", "environment-only"),

  // Browser preview (`enableAgentBrowserAccess`).
  preview_status: tool("browser", "always-allowed"),
  preview_open: tool("browser", "always-allowed"),
  preview_dialog: tool("browser", "always-allowed"),
  preview_navigate: tool("browser", "always-allowed"),
  preview_resize: tool("browser", "always-allowed"),
  preview_set_appearance: tool("browser", "always-allowed"),
  preview_snapshot: tool("browser", "always-allowed"),
  preview_act: tool("browser", "always-allowed"),
  preview_evaluate: tool("browser", "always-allowed"),
  preview_wait_for: tool("browser", "always-allowed"),
  preview_recording_start: tool("browser", "always-allowed"),
  preview_recording_stop: tool("browser", "always-allowed"),
  t3_preview_list: tool("browser", "always-allowed"),
  t3_preview_close: tool("browser", "always-allowed"),

  // Devices (`enableAgentDeviceAccess`).
  device_list: tool("device", "always-allowed"),
  device_open: tool("device", "always-allowed"),
  device_screenshot: tool("device", "always-allowed"),
  device_close: tool("device", "always-allowed"),
};

/**
 * Agents call upstream tools as `fide_*` or by their hidden `t3_*` alias; both resolve to the
 * same entry. Fide-only `fide_*` names are looked up as they are, never rewritten.
 */
export const classifyBuiltinTool = (name: string): BuiltinToolClassification | undefined =>
  Object.hasOwn(CLASSIFICATIONS, name)
    ? CLASSIFICATIONS[name]
    : Object.hasOwn(CLASSIFICATIONS, toUpstreamToolName(name))
      ? CLASSIFICATIONS[toUpstreamToolName(name)]
      : undefined;

export interface EffectiveBuiltinPolicy {
  readonly enabled: boolean;
  readonly restrictToProject: boolean;
  readonly disabledGroups: ReadonlySet<FideBuiltinToolGroupId>;
  /** Normalized to displayed (`fide_*`) names. */
  readonly disabledTools: ReadonlySet<string>;
}

/** A project's own setting wins over the environment's, which wins over the built-in default. */
export const resolveEffectiveBuiltinPolicy = (
  config: FideBuiltinToolsConfig,
  projectId: ProjectId | null,
): EffectiveBuiltinPolicy => {
  const project = projectId === null ? undefined : config.projects[projectId];
  return {
    enabled: project?.enabled ?? config.environment.enabled ?? true,
    restrictToProject: project?.restrictToProject ?? config.environment.restrictToProject ?? false,
    disabledGroups: new Set(project?.disabledGroups ?? config.environment.disabledGroups ?? []),
    disabledTools: new Set(
      (project?.disabledTools ?? config.environment.disabledTools ?? []).map(toFideToolName),
    ),
  };
};

/**
 * Effective policy for a project set (`null` = whole environment; empty set fails closed).
 * Multi-project scopes expose the union of enabled groups/tools; per-call handlers still check the target project.
 */
export const resolveEffectiveBuiltinPolicyForProjects = (
  config: FideBuiltinToolsConfig,
  projectIds: ReadonlySet<ProjectId> | null,
): EffectiveBuiltinPolicy => {
  if (projectIds === null) return resolveEffectiveBuiltinPolicy(config, null);
  if (projectIds.size === 0) {
    return {
      enabled: false,
      restrictToProject: true,
      disabledGroups: new Set(FideBuiltinToolGroupId.literals),
      disabledTools: new Set(),
    };
  }
  if (projectIds.size === 1) {
    const [only] = projectIds;
    return resolveEffectiveBuiltinPolicy(config, only!);
  }
  const policies = [...projectIds].map((id) => resolveEffectiveBuiltinPolicy(config, id));
  const enabledPolicies = policies.filter((policy) => policy.enabled);
  if (enabledPolicies.length === 0) {
    return {
      enabled: false,
      restrictToProject: true,
      disabledGroups: new Set(FideBuiltinToolGroupId.literals),
      disabledTools: new Set(),
    };
  }
  const disabledGroups = new Set<FideBuiltinToolGroupId>(
    FideBuiltinToolGroupId.literals.filter((group) =>
      enabledPolicies.every((policy) => policy.disabledGroups.has(group)),
    ),
  );
  const firstDisabledTools = enabledPolicies[0]!.disabledTools;
  const disabledTools = new Set<string>(
    [...firstDisabledTools].filter((toolName) =>
      enabledPolicies.every((policy) => policy.disabledTools.has(toolName)),
    ),
  );
  return { enabled: true, restrictToProject: true, disabledGroups, disabledTools };
};

const GROUP_TEXT: Readonly<
  Record<FideBuiltinToolDisplayGroupId, { readonly label: string; readonly description: string }>
> = {
  core: {
    label: "Core",
    description:
      "Deferred tool discovery, mid-turn messages, secret requests, structured output, and skills.",
  },
  threads: {
    label: "Threads & delegation",
    description: "Read, message, start, and move threads, and delegate work to other agents.",
  },
  sourceControl: {
    label: "Source control & issues",
    description: "Work with pull requests, CI runs, and issues.",
  },
  browser: {
    label: "Browser preview",
    description: "Open and control the shared browser preview.",
  },
  device: {
    label: "Devices",
    description: "Open and drive simulators, emulators, and connected devices.",
  },
  html: {
    label: "HTML visuals",
    description: "Show charts and other HTML visuals in the thread.",
  },
  schedules: {
    label: "Schedules & workflows",
    description: "Schedule tasks and run durable workflows.",
  },
  plugins: {
    label: "Plugin management",
    description: "List, install, enable, and remove plugins.",
  },
  environmentAdmin: {
    label: "Environment administration",
    description:
      "Manage projects, environment preferences, MCP servers, linked environments, and themes.",
  },
};

export type BuiltinToolAccess =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/**
 * Whether a caller may list or call a built-in tool. Only for tools the MCP server registered
 * itself; plugin MCP tools are governed by their plugin's settings.
 */
export const evaluateBuiltinToolAccess = (input: {
  readonly toolName: string;
  readonly policy: EffectiveBuiltinPolicy;
  /** The projects the caller is limited to, or null when it may reach any project. Empty set fails closed. */
  readonly projectScope: ReadonlySet<ProjectId> | null;
  /** An A2A or Client SDK thread, or a thread one of them started. */
  readonly externallyScoped: boolean;
}): BuiltinToolAccess => {
  const { toolName, policy, projectScope, externallyScoped } = input;
  const shown = toFideToolName(toolName);
  const classification = classifyBuiltinTool(toolName);
  if (classification === undefined) {
    return projectScope === null
      ? { allowed: true }
      : {
          allowed: false,
          reason: `${shown} is not available to threads limited to their project.`,
        };
  }
  if (!policy.enabled) {
    return {
      allowed: false,
      reason: `${shown} is turned off because the built-in Fide MCP server is disabled in Settings → Tools.`,
    };
  }
  if (externallyScoped && classification.toolMutating) {
    return {
      allowed: false,
      reason: `${shown} changes which tools agents get, which A2A and Client SDK threads cannot do.`,
    };
  }
  if (
    projectScope !== null &&
    (classification.group === "environmentAdmin" ||
      classification.projectSafety === "environment-only")
  ) {
    return {
      allowed: false,
      reason: `${shown} affects the whole environment, which threads limited to their project cannot do.`,
    };
  }
  const group = classification.group;
  if (group !== "browser" && group !== "device" && policy.disabledGroups.has(group)) {
    return {
      allowed: false,
      reason: `${shown} is turned off in Settings → Tools (${GROUP_TEXT[group].label}).`,
    };
  }
  if (policy.disabledTools.has(shown)) {
    return {
      allowed: false,
      reason: `${shown} is turned off in Settings → Tools.`,
    };
  }
  return { allowed: true };
};

const GROUP_ORDER: ReadonlyArray<FideBuiltinToolDisplayGroupId> = [
  "core",
  "threads",
  "sourceControl",
  "browser",
  "device",
  "html",
  "schedules",
  "plugins",
  "environmentAdmin",
];

export const builtinToolGroupsForUi = (): ReadonlyArray<FideBuiltinToolGroupInfo> => {
  const registered = fideBuiltInTools();
  return GROUP_ORDER.map((id) => {
    const tools = Object.entries(CLASSIFICATIONS)
      .filter(([, classification]) => classification.group === id)
      .map(([name]) => toFideToolName(name));
    const toolDetails: ReadonlyArray<FidePluginMcpTool> = tools.map(
      (name) => registered.get(name) ?? { name, modelName: name },
    );
    return {
      id,
      ...GROUP_TEXT[id],
      tools,
      toolDetails,
      ...(id === "environmentAdmin" ? { lockedWhenProjectScoped: true } : {}),
    };
  });
};
