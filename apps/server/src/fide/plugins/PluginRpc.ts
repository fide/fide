import {
  FidePluginError,
  WS_METHODS,
  type FidePluginEntry,
  type ThreadId,
  type ProjectId,
  type FidePluginsListNativeMcpInput,
  type FidePluginsInspectNativeMcpInput,
  type FidePluginsCallNativeMcpToolInput,
  type FidePluginsRemoveNativeMcpInput,
  type FidePluginsSetNativeMcpEnabledInput,
  type FidePluginsMoveNativeMcpToFideInput,
  type FidePluginsSetToolOverrideInput,
  type FidePluginsCallToolInput,
  type FidePluginsCreateSkillInput,
  type FidePluginsDeleteSkillInput,
  type FidePluginsApproveHooksInput,
  type FidePluginsSetServerEnabledInput,
  type FidePluginsSetToolEnabledInput,
  type FidePluginsWriteSkillFileInput,
  type FidePluginsDiscardInput,
  type FidePluginsExportBundleInput,
  type FidePluginsInspectMcpServerInput,
  type FidePluginsInstallInput,
  type FidePluginsListFilesInput,
  type FidePluginsOAuthCompleteInput,
  type FidePluginsOAuthSignOutInput,
  type FidePluginsOAuthStartInput,
  type FidePluginsOAuthWaitInput,
  type FidePluginsOverlapsInput,
  type FidePluginsPrepareBundleInput,
  type FidePluginsPrepareInput,
  type FidePluginsPrepareResponse,
  type FidePluginsPrepareResult,
  type FidePluginsReadFileInput,
  type FidePluginsRetryInput,
  type FidePluginsSetProjectEnabledInput,
  type FidePluginsUninstallInput,
  type FidePluginsUpdateInputsInput,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Result from "effect/Result";
import type { HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import type { McpServerIcons } from "../../mcp/McpServerIcons.ts";
import type * as McpClientOAuth from "../../mcp/McpClientOAuth.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import {
  callStandaloneMcpTool,
  callNativeMcpTool,
  inspectNativeMcpServer,
  createSkill,
  deleteSkill,
  inspectStandaloneMcpServer,
  listPluginFiles,
  readInspectableFile,
  writeSkillFile,
} from "./PluginInspect.ts";
import { scanNativeMcp } from "./NativeMcpConfigs.ts";
import { moveNativeMcpToFide, removeNativeMcp, setNativeMcpEnabled } from "./NativeMcpMutation.ts";
import {
  httpEndpoint,
  stdioEndpoint,
  matchingImport,
  pluginMcpEndpoints,
  overlapsForProject,
} from "./PluginOverlap.ts";
import { makePluginConnectionRpcHandlers } from "./PluginConnectionRpc.ts";
import type { PluginConnections } from "./PluginConnections.ts";
import type { PluginEditGrants } from "./PluginEditGrants.ts";
import { makePluginViewHandlers } from "./PluginViews.ts";
import type { PluginViewWatcher } from "./PluginViewWatcher.ts";
import { summarizeHook } from "./PluginHookEvents.ts";
import type { PluginDefinition } from "./PluginManifest.ts";
import type { PluginOAuth, PluginOAuthError } from "./PluginOAuth.ts";
import type { InstalledPlugin, PluginError, PluginRecord } from "./PluginRecord.ts";
import type { PluginSource, PrepareSourceResult, PreparedPlugin } from "./PluginSource.ts";
import type { PluginToolCatalog } from "./PluginToolCatalog.ts";

const toSummary = (definition: PluginDefinition) => ({
  status: "ok" as const,
  ...(definition.version === undefined ? {} : { version: definition.version }),
  ...(definition.description === undefined ? {} : { description: definition.description }),
  format: definition.format,
  executionTier: definition.executionTier,
  skills: definition.skills.map(({ name, description }) => ({ name, description })),
  mcpServers: definition.mcpServers.map((server) => ({
    name: server.name,
    transport: server.transport,
    // The URL template, as written: a `${inputs.KEY}` override stays unresolved here.
    runs:
      server.transport === "stdio"
        ? [server.command, ...server.args].join(" ")
        : (definition.serverUrls[server.name] ?? server.url),
  })),
  inputs: definition.inputs,
  ...(definition.connections ? { connections: definition.connections } : {}),
  ...(definition.views ? { views: definition.views } : {}),
  skipped: [...definition.skipped],
  ...(definition.hooks.length === 0 ? {} : { hooks: definition.hooks.map(summarizeHook) }),
  warnings: definition.warnings,
});

export const toFidePluginEntry = (
  plugin: InstalledPlugin,
  catalog?: PluginToolCatalog["Service"],
  projectScope: ReadonlySet<ProjectId> | null = null,
): FidePluginEntry => {
  const enabledProjectIds =
    projectScope === null
      ? plugin.enabledProjectIds
      : plugin.enabledProjectIds.filter((id) => projectScope.has(id));
  const serverSettings = plugin.serverSettings?.filter(
    (s) => s.projectId === null || projectScope === null || projectScope.has(s.projectId),
  );
  return {
    name: plugin.name,
    root: plugin.root,
    ...(plugin.version === undefined ? {} : { version: plugin.version }),
    ...(plugin.source === undefined ? {} : { source: plugin.source }),
    ...(plugin.digest === undefined ? {} : { digest: plugin.digest }),
    ...(plugin.hooksFingerprint === undefined
      ? {}
      : {
          hooksFingerprint: plugin.hooksFingerprint,
          hooksPendingReview: plugin.hooksPendingReview,
        }),
    ...(plugin.approvedHooksFingerprint === undefined
      ? {}
      : { approvedHooksFingerprint: plugin.approvedHooksFingerprint }),
    inputs: plugin.inputs,
    redactedInputs: [...plugin.redactedInputs],
    ...(plugin.viewFingerprint
      ? {
          viewFingerprint: plugin.viewFingerprint,
          viewsPendingReview: enabledProjectIds.filter(
            (id) => plugin.viewGrants?.[id] !== plugin.viewFingerprint,
          ),
        }
      : {}),
    enabledProjectIds,
    ...(serverSettings?.length ? { serverSettings } : {}),
    ...(plugin.disabledTools?.length ? { disabledTools: plugin.disabledTools } : {}),
    ...(plugin.toolOverrides === undefined ? {} : { toolOverrides: plugin.toolOverrides }),
    installedAt: plugin.installedAt,
    definition: Result.match(plugin.definition, {
      onFailure: (error) => ({ status: "unavailable" as const, problem: error.message }),
      onSuccess: toSummary,
    }),
    ...(catalog === undefined ? {} : { runtime: catalog.runtimeFor(plugin) }),
  };
};

export const toPrepareResult = (prepared: PreparedPlugin): FidePluginsPrepareResult => ({
  name: prepared.definition.name,
  install: prepared.install,
  ...(prepared.source === undefined ? {} : { source: prepared.source }),
  digest: prepared.digest,
  definition: toSummary(prepared.definition),
});

export const toPrepareResponse = (result: PrepareSourceResult): FidePluginsPrepareResponse =>
  result.kind === "marketplace" ? result.marketplace : toPrepareResult(result.prepared);

const toRpcError = (error: PluginError | PluginOAuthError) =>
  new FidePluginError({ message: error.message });

/** What plugin overlap & inspection RPCs read from the local server. */
export interface PluginProjectContext {
  readonly icons?: McpServerIcons["Service"] | undefined;
  readonly getViewProject?: (threadId: ThreadId) => Effect.Effect<ProjectId, FidePluginError>;
  readonly settings: ServerSettingsService["Service"];
  readonly stateDir: string;
  readonly path: Path.Path;
  readonly getProviders?: Effect.Effect<ReadonlyArray<ServerProvider>> | undefined;
  readonly projectRoots?: Effect.Effect<ReadonlyArray<string>, FidePluginError> | undefined;
  readonly projectRoot?:
    | ((projectId: ProjectId) => Effect.Effect<string, FidePluginError>)
    | undefined;
  readonly hostEnv?: NodeJS.ProcessEnv | undefined;
  readonly spawner?: Option.Option<ChildProcessSpawner["Service"]> | undefined;
  readonly httpClient?: Option.Option<HttpClient.HttpClient> | undefined;
  readonly viewWatcher?: PluginViewWatcher["Service"] | undefined;
  readonly editGrants?: PluginEditGrants["Service"] | undefined;
  readonly connections?: PluginConnections["Service"] | undefined;
  readonly mcpOAuth?: McpClientOAuth.McpClientOAuth["Service"] | undefined;
}

/** Handlers for the `fide.plugins.*` RPCs; ws.ts spreads them into its handler map. */
export const makePluginRpcHandlers = (
  record: PluginRecord["Service"],
  source: PluginSource["Service"],
  projectContext: PluginProjectContext,
  catalog?: PluginToolCatalog["Service"],
  oauth?: PluginOAuth["Service"],
) => {
  const skillAccess = {
    record,
    getProviders: projectContext.getProviders,
    projectRoots: projectContext.projectRoots,
  };
  const toEntry = (plugin: InstalledPlugin) => toFidePluginEntry(plugin, catalog);
  const withRecord = <A>(
    run: (record: PluginRecord["Service"]) => Effect.Effect<A, PluginError>,
  ): Effect.Effect<A, FidePluginError> => run(record).pipe(Effect.mapError(toRpcError));
  const withSource = <A>(
    run: (source: PluginSource["Service"]) => Effect.Effect<A, PluginError>,
  ): Effect.Effect<A, FidePluginError> => run(source).pipe(Effect.mapError(toRpcError));
  const withOAuth = <A>(
    run: (service: PluginOAuth["Service"]) => Effect.Effect<A, PluginOAuthError>,
  ): Effect.Effect<A, FidePluginError> =>
    oauth === undefined
      ? Effect.fail(
          new FidePluginError({ message: "Plugin OAuth is unavailable on this environment." }),
        )
      : run(oauth).pipe(Effect.mapError(toRpcError));
  // Only origins discovered on this connection can be contacted. Never accept a URL from a client.
  const nativeOrigins = new Map<ProjectId | undefined, Map<string, string>>();
  const nativeOptions = Effect.fn("PluginRpc.nativeOptions")(function* (projectId?: ProjectId) {
    if (projectId === undefined) return { env: projectContext.hostEnv, projectRoot: undefined };
    if (projectContext.projectRoot === undefined) {
      return yield* new FidePluginError({
        message: "Registered project workspaces are unavailable.",
      });
    }
    const projectRoot = yield* projectContext.projectRoot(projectId);
    return { env: projectContext.hostEnv, projectRoot };
  });
  const loadEntry = Effect.fn("PluginRpc.loadEntry")(function* (name: string) {
    const after = yield* withRecord((service) => service.list());
    const plugin = after.find((candidate) => candidate.name === name);
    if (plugin === undefined) {
      return yield* new FidePluginError({
        message: `Plugin "${name}" is not installed.`,
      });
    }
    return toEntry(plugin);
  });
  return {
    [WS_METHODS.fidePluginsList]: (_input: unknown) =>
      withRecord((service) =>
        service.list().pipe(Effect.map((plugins) => ({ plugins: plugins.map(toEntry) }))),
      ),
    [WS_METHODS.fidePluginsOverlaps]: Effect.fn("PluginRpc.overlaps")(function* ({
      projectId,
    }: FidePluginsOverlapsInput) {
      const { settings, stateDir, path } = projectContext;
      const snapshot = yield* settings.getSettings.pipe(
        Effect.tapError((error) => Effect.logWarning("Could not read MCP settings", error._tag)),
        Effect.mapError(
          () => new FidePluginError({ message: "Could not read standalone MCP settings." }),
        ),
      );
      const overlaps = yield* withRecord(() =>
        overlapsForProject({
          projectId,
          settings: snapshot,
          plugins: record.list(),
          record,
          stateDir,
          path,
        }),
      );
      return { overlaps };
    }),
    [WS_METHODS.fidePluginsPrepare]: (input: FidePluginsPrepareInput) =>
      withSource((service) =>
        service.prepareOrBrowse(input.source).pipe(Effect.map(toPrepareResponse)),
      ),
    [WS_METHODS.fidePluginsExportBundle]: Effect.fn("PluginRpc.exportBundle")(function* (
      input: FidePluginsExportBundleInput,
    ) {
      if ("root" in input) {
        const exported = yield* withSource((service) => service.exportFolderBundle(input.root));
        return {
          name: exported.name,
          files: exported.files,
          inputs: {},
        };
      }
      const plugins = yield* withRecord((service) => service.list());
      const plugin = plugins.find((candidate) => candidate.name === input.name);
      if (plugin === undefined) {
        return yield* new FidePluginError({
          message: `Plugin "${input.name}" is not installed.`,
        });
      }
      const files = yield* withSource((service) => service.exportBundle(plugin.root));
      return {
        name: plugin.name,
        files,
        ...(plugin.source === undefined ? {} : { source: plugin.source }),
        inputs: plugin.inputs,
        ...(plugin.disabledTools?.length ? { disabledTools: plugin.disabledTools } : {}),
        ...(plugin.toolOverrides === undefined ? {} : { toolOverrides: plugin.toolOverrides }),
      };
    }),
    [WS_METHODS.fidePluginsPrepareBundle]: (input: FidePluginsPrepareBundleInput) =>
      withSource((service) =>
        service
          .prepareBundle({
            files: input.files,
            ...(input.source === undefined ? {} : { source: input.source }),
          })
          .pipe(Effect.map(toPrepareResult)),
      ),
    [WS_METHODS.fidePluginsDiscard]: (input: FidePluginsDiscardInput) =>
      withSource((service) => service.discard(input.staged)),
    [WS_METHODS.fidePluginsInstall]: (input: FidePluginsInstallInput) => {
      const { inputs, enabledProjectIds, expectedDigest } = input;
      // Installing from the review that lists a plugin's hooks approves them.
      const options = {
        approveHooks: true,
        approveViews: input.approveViews === true && expectedDigest !== undefined,
        ...(inputs === undefined ? {} : { inputs }),
        ...(enabledProjectIds === undefined ? {} : { enabledProjectIds }),
        ...(expectedDigest === undefined ? {} : { expectedDigest }),
      };
      if ("root" in input) {
        return withRecord((service) =>
          service.install({ root: input.root, ...options }).pipe(Effect.map(toEntry)),
        );
      }
      return source
        .withStaged(input.staged, ({ root, source: origin, digest }) =>
          record.install({
            root,
            managed: true,
            ...(origin === undefined ? {} : { source: origin }),
            digest,
            ...options,
          }),
        )
        .pipe(Effect.map(toEntry), Effect.mapError(toRpcError));
    },
    [WS_METHODS.fidePluginsApproveHooks]: (input: FidePluginsApproveHooksInput) =>
      withRecord((service) => service.approveHooks(input).pipe(Effect.map(toEntry))),
    [WS_METHODS.fidePluginsUninstall]: (input: FidePluginsUninstallInput) =>
      withRecord((service) => service.uninstall(input.name)).pipe(
        Effect.tap(() =>
          Effect.all([
            projectContext.editGrants
              ? projectContext.editGrants.revokePlugin(input.name)
              : Effect.void,
            projectContext.connections
              ? projectContext.connections.unbindPlugin(input.name).pipe(Effect.ignore)
              : Effect.void,
          ]),
        ),
      ),
    [WS_METHODS.fidePluginsSetProjectEnabled]: (input: FidePluginsSetProjectEnabledInput) =>
      withRecord((service) => service.setProjectEnabled(input).pipe(Effect.map(toEntry))),
    [WS_METHODS.fidePluginsNativeMcpIcons]: Effect.fn("PluginRpc.nativeMcpIcons")(function* (
      input: FidePluginsListNativeMcpInput,
    ) {
      const icons = projectContext.icons;
      const origins = nativeOrigins.get(input.projectId);
      if (!icons || !origins) return {};
      const found = new Map(
        yield* Effect.forEach(
          new Set(origins.values()),
          (origin) => icons.iconFor(origin).pipe(Effect.map((icon) => [origin, icon] as const)),
          { concurrency: 4 },
        ),
      );
      const result: Record<string, string> = {};
      for (const [key, origin] of origins) {
        const icon = found.get(origin);
        if (icon) result[key] = icon;
      }
      return result;
    }),
    [WS_METHODS.fidePluginsListNativeMcp]: Effect.fn("PluginRpc.listNativeMcp")(function* (
      input: FidePluginsListNativeMcpInput,
    ) {
      const options = yield* nativeOptions(input.projectId);
      const { entries, issues } = yield* scanNativeMcp(options);
      nativeOrigins.delete(input.projectId);
      if (entries.length === 0) return { servers: [], issues };
      const endpoints = yield* withRecord(() =>
        Effect.gen(function* () {
          return yield* pluginMcpEndpoints({
            ...projectContext,
            projectId: input.projectId,
            plugins: yield* record.list(),
            record,
          });
        }),
      );
      const snapshot = yield* projectContext.settings.getSettings.pipe(
        Effect.tapError((error) => Effect.logWarning("Could not read MCP settings", error._tag)),
        Effect.mapError(() => new FidePluginError({ message: "Could not read MCP settings." })),
      );
      const configs =
        input.projectId === undefined
          ? snapshot.mcpServers
          : (snapshot.projectSettingsOverrides[input.projectId]?.mcpServers ?? {});
      const origins = new Map<string, string>();
      const servers = entries.map(({ server, transport }) => {
        const endpoint =
          transport.type === "http"
            ? httpEndpoint(transport.url)
            : stdioEndpoint(
                transport.command,
                transport.args,
                projectContext.path,
                server.scope === "project" ? options.projectRoot : undefined,
              );
        const pluginMatches = endpoints
          .filter((e) => e.endpoint === endpoint)
          .map((e) => ({
            plugin: e.plugin,
            server: e.pluginServer,
            ...(e.enabledHere === undefined ? {} : { enabledHere: e.enabledHere }),
          }));
        const addedAs = matchingImport(server.name, transport, configs);
        const origin = transport.type === "http" ? URL.parse(transport.url)?.origin : undefined;
        if (origin && projectContext.icons) origins.set(server.fingerprint, origin);
        return {
          ...server,
          ...(addedAs ? { addedAs } : {}),
          ...(pluginMatches.length ? { pluginMatches } : {}),
        };
      });
      if (origins.size) nativeOrigins.set(input.projectId, origins);
      return { servers, issues, ...(origins.size ? { hasIconLookups: true } : {}) };
    }),
    [WS_METHODS.fidePluginsInspectNativeMcp]: Effect.fn("PluginRpc.inspectNativeMcp")(function* (
      input: FidePluginsInspectNativeMcpInput,
    ) {
      return yield* inspectNativeMcpServer(
        yield* nativeOptions(input.projectId),
        projectContext,
        input,
      );
    }),
    [WS_METHODS.fidePluginsCallNativeMcpTool]: Effect.fn("PluginRpc.callNativeMcpTool")(function* (
      input: FidePluginsCallNativeMcpToolInput,
    ) {
      return yield* callNativeMcpTool(yield* nativeOptions(input.projectId), projectContext, input);
    }),
    [WS_METHODS.fidePluginsRemoveNativeMcp]: Effect.fn("PluginRpc.removeNativeMcp")(function* (
      input: FidePluginsRemoveNativeMcpInput,
    ) {
      return yield* removeNativeMcp(yield* nativeOptions(input.projectId), input);
    }),
    [WS_METHODS.fidePluginsSetNativeMcpEnabled]: Effect.fn("PluginRpc.setNativeMcpEnabled")(
      function* (input: FidePluginsSetNativeMcpEnabledInput) {
        return yield* setNativeMcpEnabled(yield* nativeOptions(input.projectId), input);
      },
    ),
    [WS_METHODS.fidePluginsMoveNativeMcpToFide]: Effect.fn("PluginRpc.moveNativeMcpToFide")(
      function* (input: FidePluginsMoveNativeMcpToFideInput) {
        return yield* moveNativeMcpToFide(
          yield* nativeOptions(input.projectId),
          projectContext.settings,
          input,
        );
      },
    ),
    [WS_METHODS.fidePluginsSetToolOverride]: Effect.fn("PluginRpc.setToolOverride")(function* (
      input: FidePluginsSetToolOverrideInput,
    ) {
      const updated = yield* withRecord((service) => service.setToolOverride(input));
      if (catalog !== undefined) yield* catalog.sync();
      return toEntry(updated);
    }),
    [WS_METHODS.fidePluginsSetServerEnabled]: Effect.fn("PluginRpc.setServerEnabled")(function* (
      input: FidePluginsSetServerEnabledInput,
    ) {
      const updated = yield* withRecord((service) => service.setServerEnabled(input));
      if (catalog !== undefined) yield* catalog.sync();
      return toEntry(updated);
    }),
    [WS_METHODS.fidePluginsSetToolEnabled]: Effect.fn("PluginRpc.setToolEnabled")(function* (
      input: FidePluginsSetToolEnabledInput,
    ) {
      const updated = yield* withRecord((service) => service.setToolEnabled(input));
      if (catalog !== undefined) yield* catalog.sync();
      return toEntry(updated);
    }),
    ...makePluginConnectionRpcHandlers({
      record,
      connections: projectContext.connections,
      projectContext,
      catalog,
      mcpOAuth: projectContext.mcpOAuth,
    }),
    ...makePluginViewHandlers(
      record,
      projectContext.getViewProject,
      catalog,
      projectContext.viewWatcher,
      projectContext.editGrants,
      {
        record,
        connections: projectContext.connections,
        projectContext,
        catalog,
        mcpOAuth: projectContext.mcpOAuth,
      },
    ),
    [WS_METHODS.fidePluginsCallTool]: (input: FidePluginsCallToolInput) => {
      if (input.kind === "standalone") {
        return callStandaloneMcpTool({ ...projectContext, input });
      }
      return catalog === undefined
        ? Effect.fail(new FidePluginError({ message: "Plugin MCP connections are unavailable." }))
        : catalog.callTool(input.plugin, input.toolName, input.arguments);
    },
    [WS_METHODS.fidePluginsWriteSkillFile]: (input: FidePluginsWriteSkillFileInput) =>
      writeSkillFile({ ...skillAccess, input }),
    [WS_METHODS.fidePluginsCreateSkill]: (input: FidePluginsCreateSkillInput) =>
      createSkill({ ...skillAccess, input }),
    [WS_METHODS.fidePluginsDeleteSkill]: (input: FidePluginsDeleteSkillInput) =>
      deleteSkill({ ...skillAccess, input }),
    [WS_METHODS.fidePluginsUpdateInputs]: Effect.fn("PluginRpc.updateInputs")(function* (
      input: FidePluginsUpdateInputsInput,
    ) {
      const updated = yield* withRecord((service) => service.updateInputs(input));
      if (catalog !== undefined) {
        yield* catalog.sync();
      }
      return toEntry(updated);
    }),
    [WS_METHODS.fidePluginsRetry]: Effect.fn("PluginRpc.retry")(function* (
      input: FidePluginsRetryInput,
    ) {
      const before = yield* withRecord((service) => service.list());
      if (!before.some((candidate) => candidate.name === input.name)) {
        return yield* new FidePluginError({
          message: `Plugin "${input.name}" is not installed.`,
        });
      }
      if (catalog !== undefined) {
        yield* catalog.retry(input.name);
      }
      return yield* loadEntry(input.name);
    }),
    [WS_METHODS.fidePluginsOAuthStart]: (input: FidePluginsOAuthStartInput) =>
      withOAuth((service) =>
        service.startSignIn({
          plugin: input.name,
          server: input.server,
          ...(input.callbackOrigin === undefined ? {} : { callbackOrigin: input.callbackOrigin }),
        }),
      ),
    [WS_METHODS.fidePluginsOAuthComplete]: Effect.fn("PluginRpc.oauthComplete")(function* (
      input: FidePluginsOAuthCompleteInput,
    ) {
      const done = yield* withOAuth((service) =>
        service.completeFromRedirectUrl({
          flowId: input.flowId,
          redirectUrl: input.redirectUrl,
        }),
      );
      return yield* loadEntry(done.plugin);
    }),
    [WS_METHODS.fidePluginsOAuthWait]: Effect.fn("PluginRpc.oauthWait")(function* (
      input: FidePluginsOAuthWaitInput,
    ) {
      const done = yield* withOAuth((service) => service.waitForFlow(input.flowId));
      return yield* loadEntry(done.plugin);
    }),
    [WS_METHODS.fidePluginsOAuthSignOut]: Effect.fn("PluginRpc.oauthSignOut")(function* (
      input: FidePluginsOAuthSignOutInput,
    ) {
      yield* withOAuth((service) => service.signOut({ plugin: input.name, server: input.server }));
      return yield* loadEntry(input.name);
    }),
    [WS_METHODS.fidePluginsListFiles]: (input: FidePluginsListFilesInput) =>
      listPluginFiles({ record, name: input.name }),
    [WS_METHODS.fidePluginsReadFile]: (input: FidePluginsReadFileInput) =>
      readInspectableFile({
        ...skillAccess,
        settings: projectContext.settings,
        input,
      }),
    [WS_METHODS.fidePluginsInspectMcpServer]: (input: FidePluginsInspectMcpServerInput) =>
      inspectStandaloneMcpServer({
        settings: projectContext.settings,
        hostEnv: projectContext.hostEnv,
        spawner: projectContext.spawner,
        httpClient: projectContext.httpClient,
        mcpOAuth: projectContext.mcpOAuth,
        name: input.name,
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      }),
  };
};
