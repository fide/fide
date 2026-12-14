import {
  FidePluginError,
  WS_METHODS,
  type FidePluginGrantEditAccess,
  type FidePluginOpenView,
  type FidePluginWatchView,
  type FidePluginViewCall,
  type FidePluginViewAccess,
  type FidePluginViewUpdate,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import type { PluginProjectContext } from "./PluginRpc.ts";
import {
  callBoundConnectionTool,
  reconcileLiveConnections,
  type PluginConnectionRuntimeDeps,
} from "./PluginConnectionRpc.ts";
import type { PluginEditGrants } from "./PluginEditGrants.ts";
import { readViewHtml } from "./PluginInspect.ts";
import type { PluginRecord } from "./PluginRecord.ts";
import type { PluginToolCatalog } from "./PluginToolCatalog.ts";
import {
  hashViewHtml,
  makePluginViewWatcher,
  type PluginViewWatcher,
} from "./PluginViewWatcher.ts";

const limit = 2 * 1024 * 1024;
const problem = (message: string) => new FidePluginError({ message });
export function makePluginViewHandlers(
  record: PluginRecord["Service"],
  getProject: PluginProjectContext["getViewProject"],
  catalog?: PluginToolCatalog["Service"],
  viewWatcher?: PluginViewWatcher["Service"],
  editGrants?: PluginEditGrants["Service"],
  connectionDeps?: PluginConnectionRuntimeDeps,
) {
  const watcher = viewWatcher ?? makePluginViewWatcher({ limitBytes: limit });
  const resolve = Effect.fn("PluginViews.resolve")(function* (
    input: typeof FidePluginOpenView.Type,
    grant: string | null,
  ) {
    if (!getProject) return yield* problem("Thread lookup is unavailable.");
    const projectId = yield* getProject(input.threadId);
    const plugins = yield* record.list().pipe(Effect.mapError((e) => problem(e.message)));
    const plugin = plugins.find((p) => p.name === input.plugin);
    if (!plugin?.enabledProjectIds.includes(projectId))
      return yield* problem("Enable this plugin for the thread’s project in Tools.");
    if (Result.isFailure(plugin.definition))
      return yield* problem(plugin.definition.failure.message);
    const view = plugin.definition.success.views?.find((v) => v.id === input.viewId);
    if (!view) return yield* problem("This plugin no longer provides that view.");
    const fingerprint = plugin.viewFingerprint;
    if (!fingerprint) return yield* problem("Unable to verify the view permissions.");
    const approved = plugin.viewGrants?.[projectId] === fingerprint;
    if (grant !== null && (!approved || fingerprint !== grant))
      return yield* problem("View permissions changed. Reopen the view to review access.");
    const lookupTool = (ownerName: string, server: string, name: string) => {
      const owner = plugins.find((p) => p.name === ownerName);
      if (!owner?.enabledProjectIds.includes(projectId) || Result.isFailure(owner.definition)) {
        return `Enable ${ownerName} for this project in Tools.`;
      }
      const status = catalog?.serverStatus(ownerName, server);
      if (status?.status === "needs-auth")
        return `Sign in to ${ownerName}/${server} in Tools, then retry.`;
      const tool =
        status?.status === "connected" ? status.tools?.find((t) => t.name === name) : undefined;
      if (!tool)
        return `Check ${ownerName}/${server} in Tools. It must be connected and offer ${name}.`;
      return tool;
    };
    return {
      projectId,
      plugin,
      view,
      lookupTool,
      getProject,
      fingerprint,
      approved,
      views: plugin.definition.success.views ?? [],
    };
  });
  return {
    [WS_METHODS.fidePluginViewAccess]: Effect.fn("PluginViews.access")(function* (
      input: typeof FidePluginViewAccess.Type,
    ) {
      const {
        projectId,
        view,
        getProject: projectFor,
      } = yield* resolve(input, input.viewFingerprint);
      if (projectId !== input.projectId || !view.actions?.includes(input.action))
        return yield* problem("This view no longer has access to that action in this project.");
      if (input.action === "thread.open") {
        if (!input.targetThreadId || (yield* projectFor(input.targetThreadId)) !== projectId)
          return yield* problem("Choose an existing thread in this project.");
      } else if (input.targetThreadId !== undefined) {
        return yield* problem("Only thread.open accepts another thread.");
      }
    }),
    [WS_METHODS.fidePluginOpenView]: Effect.fn("PluginViews.open")(function* (
      input: typeof FidePluginOpenView.Type,
    ) {
      const { projectId, plugin, view, lookupTool, fingerprint, approved, views } = yield* resolve(
        input,
        null,
      );
      if (!approved)
        return { view, projectId, html: "", viewFingerprint: fingerprint, review: views };
      const declaredDeps = Result.isSuccess(plugin.definition)
        ? (plugin.definition.success.connections ?? [])
        : [];
      for (const tool of view.tools ?? []) {
        const opening = view.openingTool;
        if (tool.optional && opening?.name !== tool.name) continue;
        const externalDep =
          tool.plugin === undefined
            ? declaredDeps.find((dep) => dep.id === tool.connection)
            : undefined;
        if (externalDep) {
          if (!connectionDeps?.connections) {
            return yield* problem(
              `Bind "${externalDep.id}" for ${plugin.name} in Tools before opening this view.`,
            );
          }
          const { connections } = yield* reconcileLiveConnections(connectionDeps);
          const resolved = yield* connectionDeps.connections.resolveBinding({
            projectId,
            plugin: plugin.name,
            dependencyId: externalDep.id,
            liveConnections: connections,
          });
          if (!resolved) {
            return yield* problem(
              `Bind "${externalDep.id}" for ${plugin.name} in Tools (or re-bind if its source changed).`,
            );
          }
          continue;
        }
        const owner = tool.plugin ?? plugin.name;
        const found = lookupTool(owner, tool.connection, tool.name);
        if (typeof found === "string") return yield* problem(found);
        if (opening?.name === tool.name) {
          const schema = found.inputSchema;
          if (
            schema &&
            typeof schema === "object" &&
            "required" in schema &&
            Array.isArray(schema.required)
          ) {
            const missing = schema.required.filter(
              (key): key is string =>
                typeof key === "string" && !Object.hasOwn(opening.arguments, key),
            );
            if (missing.length)
              return yield* problem(
                `${tool.name} needs input: ${missing.join(", ")}. Supply it in openingTool.arguments or collect it in the view before calling the tool.`,
              );
          }
        }
      }
      const source = view.source;
      const html =
        "entry" in source
          ? yield* readViewHtml(plugin.root, source.entry, limit)
          : catalog
            ? yield* catalog.readView(plugin.name, source.server, source.resourceUri)
            : yield* problem("MCP connections unavailable.");
      if (!html.trim() || Buffer.byteLength(html) > limit)
        return yield* problem("The view needs a nonempty HTML document up to 2 MiB.");
      const contentHash = hashViewHtml(html);
      if ("entry" in source && input.knownContentHash === contentHash) {
        return {
          view,
          projectId,
          html: "",
          contentHash,
          unchanged: true,
          viewFingerprint: fingerprint,
        };
      }
      return { view, projectId, html, contentHash, viewFingerprint: fingerprint };
    }),
    [WS_METHODS.fidePluginWatchView]: (input: typeof FidePluginWatchView.Type) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { plugin, view } = yield* resolve(input, null);
          if (!("entry" in view.source)) return Stream.empty;
          const initialHtml = yield* readViewHtml(plugin.root, view.source.entry, limit).pipe(
            Effect.option,
          );
          const initialHash =
            Option.isSome(initialHtml) &&
            initialHtml.value.trim().length > 0 &&
            Buffer.byteLength(initialHtml.value) <= limit
              ? hashViewHtml(initialHtml.value)
              : null;
          return watcher.watch(plugin.root, view.source.entry, initialHash).pipe(
            Stream.mapEffect((contentHash) =>
              resolve(input, null).pipe(
                Effect.map(
                  (latest): FidePluginViewUpdate => ({
                    contentHash,
                    viewFingerprint: latest.fingerprint,
                    requiresReview: !latest.approved,
                  }),
                ),
                Effect.option,
              ),
            ),
            Stream.filter(Option.isSome),
            Stream.map((update) => update.value),
          );
        }),
      ),
    [WS_METHODS.fidePluginGrantEditAccess]: Effect.fn("PluginViews.grantEditAccess")(function* (
      input: typeof FidePluginGrantEditAccess.Type,
    ) {
      if (!getProject) return yield* problem("Thread lookup is unavailable.");
      const projectId = yield* getProject(input.threadId);
      const plugins = yield* record.list().pipe(Effect.mapError((e) => problem(e.message)));
      const plugin = plugins.find((p) => p.name === input.plugin);
      if (!plugin) return yield* problem(`Plugin "${input.plugin}" is not installed.`);
      if (!plugin.enabledProjectIds.includes(projectId))
        return yield* problem("Enable this plugin for the thread’s project in Tools.");
      const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
      const resolvedRoot = Option.isSome(fs)
        ? yield* fs.value.realPath(plugin.root).pipe(Effect.orElseSucceed(() => plugin.root))
        : plugin.root;
      if (editGrants) {
        yield* editGrants.grant(input.threadId, plugin.name, resolvedRoot);
      }
      return {
        plugin: plugin.name,
        root: resolvedRoot,
        localFolder: plugin.source === undefined,
      };
    }),
    [WS_METHODS.fidePluginViewCall]: Effect.fn("PluginViews.call")(function* (
      input: typeof FidePluginViewCall.Type,
    ) {
      const { plugin, view, lookupTool, projectId } = yield* resolve(input, input.viewFingerprint);
      const declaredTool = view.tools?.find(
        (t) =>
          t.name === input.tool &&
          t.connection === input.connection &&
          (t.plugin ?? input.plugin) === input.owner,
      );
      if (projectId !== input.projectId || !declaredTool)
        return yield* problem("This view did not request that tool.");
      const externalDep =
        declaredTool.plugin === undefined && Result.isSuccess(plugin.definition)
          ? plugin.definition.success.connections?.find((dep) => dep.id === declaredTool.connection)
          : undefined;
      if (externalDep) {
        if (!connectionDeps) {
          return yield* problem("Connection bindings are unavailable on this environment.");
        }
        return yield* callBoundConnectionTool(connectionDeps, {
          projectId,
          plugin,
          dependency: externalDep,
          toolName: input.tool,
          arguments: input.arguments,
        });
      }
      if (!catalog) return yield* problem("MCP connections unavailable.");
      const found = lookupTool(input.owner, input.connection, input.tool);
      if (typeof found === "string") return yield* problem(found);
      return yield* catalog.callTool(input.owner, input.tool, input.arguments, input.connection);
    }),
  };
}
