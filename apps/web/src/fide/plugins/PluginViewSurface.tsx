import { PluginViewPermissions } from "./PluginViewPermissions";
import {
  makeMcpAppHost,
  McpAppHostRefusal,
  mcpAppStyleVariables,
  type McpAppHost,
} from "@t3tools/client-runtime/mcp-apps";
import {
  type FidePluginViewAction,
  type FidePluginViewDocument,
  type FidePluginViewUpdate,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { injectMcpAppDocumentBootstrap, injectMcpAppCsp } from "@t3tools/shared/mcpApp";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import { useNavigate } from "@tanstack/react-router";
import { buildThreadRouteParams } from "~/threadRoutes";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useContext, useEffect, useRef, useState } from "react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useProject, useThreadShell } from "~/state/entities";
import { isElectron } from "~/env";
import { APP_VERSION } from "~/branding";
import { attachMcpAppDocumentLink } from "~/components/chat/mcpAppDocumentLink";
import { Button } from "~/components/ui/button";
import { requestConfirmDialog } from "~/confirmDialog";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { randomUUID } from "~/lib/utils";
import { useRightPanelStore, type RightPanelSurface } from "~/rightPanelStore";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  failureMessage,
  openPluginViewCommand,
  pluginList,
  pluginViewCallCommand,
  pluginViewAccessCommand,
  pluginViewWatchSubscription,
  setProjectEnabledCommand,
  pluginCommandOptions,
} from "./pluginCommands";
import { pluginViewHtmlCache } from "./pluginViewHtmlCache";
import { useAskAgent } from "./useAskAgent";

interface Props {
  threadRef: ScopedThreadRef;
  surface: Extract<RightPanelSurface, { kind: "plugin-view" }>;
  visible: boolean;
  onSendAppMessage: (text: string) => Promise<void>;
}
const refuse = (message: string): never => {
  throw new McpAppHostRefusal({ message });
};
const unsupported = async () => refuse("This operation is unavailable in plugin views.");

export default function PluginViewSurface(props: Props) {
  const thread = useThreadShell(props.threadRef);
  const [attempt, retry] = useState(0);
  if (!thread) return <div className="p-4 text-sm">Open a saved thread to use plugin views.</div>;
  return (
    <ViewLoader
      key={`${thread.projectId}:${attempt}:${props.surface.reloadNonce ?? 0}`}
      {...props}
      retry={() => retry((n) => n + 1)}
    />
  );
}
function ViewWatchBridge({
  threadRef,
  plugin,
  viewId,
  onUpdate,
}: {
  threadRef: ScopedThreadRef;
  plugin: string;
  viewId: string;
  onUpdate: (update: FidePluginViewUpdate) => void;
}) {
  const updateResult = useAtomValue(
    pluginViewWatchSubscription({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, plugin, viewId },
    }),
  );
  const update = AsyncResult.isSuccess(updateResult) ? updateResult.value : null;
  const lastSeenRef = useRef<string | null>(null);
  const handleUpdate = useStableCallback(onUpdate);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forward server file-watch updates into the active view loader
  useEffect(() => {
    if (!update) return;
    const token = `${update.contentHash}:${update.viewFingerprint}:${update.requiresReview}`;
    if (lastSeenRef.current === token) return;
    lastSeenRef.current = token;
    handleUpdate(update);
  }, [handleUpdate, update]);
  return null;
}
function ViewLoader(props: Props & { retry: () => void }) {
  const { environmentId, threadId } = props.threadRef;
  const { plugin, viewId } = props.surface;
  const open = useStableCallback(useAtomCommand(openPluginViewCommand, pluginCommandOptions));

  const registry = useContext(RegistryContext);
  const review = useAtomCommand(setProjectEnabledCommand, pluginCommandOptions);
  const pluginsResult = useAtomValue(pluginList({ environmentId, input: {} }));
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<FidePluginViewDocument | string | null>(null);
  const [pendingUpdateHash, setPendingUpdateHash] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const reloadControllerRef = useRef<AbortController | null>(null);
  const openWithCache = useStableCallback(
    async (signal: AbortSignal): Promise<FidePluginViewDocument | string> => {
      const cacheKey = { environmentId, plugin, viewId };
      const cached = pluginViewHtmlCache.get(cacheKey);
      const outcome = await open(
        {
          environmentId,
          input: {
            threadId,
            plugin,
            viewId,
            ...(cached ? { knownContentHash: cached.contentHash } : {}),
          },
        },
        { signal },
      );
      if (outcome._tag !== "Success") {
        pluginViewHtmlCache.delete(cacheKey);
        return failureMessage(outcome);
      }
      const doc = outcome.value;
      if (doc.review) {
        pluginViewHtmlCache.delete(cacheKey);
        return doc;
      }
      if (doc.unchanged) {
        if (cached && cached.contentHash === doc.contentHash) {
          return { ...doc, html: cached.html };
        }
        // Cache was evicted mid-flight; re-fetch full HTML without knownContentHash.
        const fullOutcome = await open(
          { environmentId, input: { threadId, plugin, viewId } },
          { signal },
        );
        if (fullOutcome._tag !== "Success") return failureMessage(fullOutcome);
        if (
          !fullOutcome.value.review &&
          "entry" in fullOutcome.value.view.source &&
          fullOutcome.value.contentHash
        ) {
          pluginViewHtmlCache.set(
            cacheKey,
            fullOutcome.value.contentHash,
            fullOutcome.value.html,
          );
        }
        return fullOutcome.value;
      }
      if ("entry" in doc.view.source && doc.contentHash) {
        pluginViewHtmlCache.set(cacheKey, doc.contentHash, doc.html);
      }
      return doc;
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the remote document read when the tab unmounts
  useEffect(() => {
    const controller = new AbortController();
    void openWithCache(controller.signal).then((outcome) => {
      if (!controller.signal.aborted) setResult(outcome);
    });
    return () => {
      controller.abort();
      reloadControllerRef.current?.abort();
    };
  }, [openWithCache]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- immediately invalidate mounted or hidden views when the plugin is disabled, uninstalled, or its permissions change
  useEffect(() => {
    if (result === null || typeof result === "string" || result.review) return;
    if (!AsyncResult.isSuccess(pluginsResult)) return;
    const entry = pluginsResult.value.plugins.find((candidate) => candidate.name === plugin);
    const revoked =
      !entry ||
      !entry.enabledProjectIds.includes(result.projectId) ||
      entry.definition.status !== "ok" ||
      entry.viewFingerprint !== result.viewFingerprint ||
      entry.viewsPendingReview?.includes(result.projectId) === true;
    if (!revoked) return;
    pluginViewHtmlCache.invalidatePlugin(environmentId, plugin);
    props.retry();
  }, [environmentId, plugin, pluginsResult, props, result]);
  const refreshInPlace = useStableCallback(async () => {
    reloadControllerRef.current?.abort();
    const controller = new AbortController();
    reloadControllerRef.current = controller;
    const outcome = await openWithCache(controller.signal);
    if (controller.signal.aborted) return;
    if (typeof outcome !== "string") {
      setRefreshError(null);
      setPendingUpdateHash(null);
      setResult(outcome);
    } else {
      setRefreshError(outcome);
    }
  });
  const handleWatchUpdate = useStableCallback((update: FidePluginViewUpdate) => {
    if (result === null || typeof result === "string") return;
    if (update.requiresReview) {
      props.retry();
      return;
    }
    if (update.contentHash === result.contentHash) {
      setPendingUpdateHash(null);
      setRefreshError(null);
      return;
    }
    if (props.surface.autoReload) {
      void refreshInPlace();
    } else {
      setPendingUpdateHash(update.contentHash);
    }
  });
  if (result === null) return <div className="p-4 text-sm">Opening {props.surface.title}…</div>;
  if (typeof result === "string")
    return (
      <div className="space-y-3 p-4 text-sm">
        <p>{result}</p>
        <Button
          onClick={() => {
            props.retry();
          }}
        >
          Try again
        </Button>
      </div>
    );
  if (result.review)
    return (
      <div className="h-full space-y-4 overflow-auto p-4">
        <PluginViewPermissions plugin={plugin} views={result.review} />
        <p className="text-sm">
          Approval applies to everyone using this plugin in this project. Turn the plugin off in
          Tools to revoke access.
        </p>
        <Button
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            const outcome = await review({
              environmentId,
              input: {
                name: plugin,
                projectId: result.projectId,
                enabled: true,
                reviewOnly: true,
                viewFingerprint: result.viewFingerprint,
              },
            });
            if (outcome._tag === "Success") {
              registry.refresh(pluginList({ environmentId, input: {} }));
              props.retry();
            } else {
              setSaving(false);
              setResult(failureMessage(outcome));
            }
          }}
        >
          Allow for this project
        </Button>
      </div>
    );
  const bundled = "entry" in result.view.source;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {bundled ? (
        <ViewWatchBridge
          threadRef={props.threadRef}
          plugin={plugin}
          viewId={viewId}
          onUpdate={handleWatchUpdate}
        />
      ) : null}
      {refreshError ? (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          <span className="min-w-0 truncate">Could not reload updated view: {refreshError}</span>
          <Button size="xs" variant="ghost" onClick={() => void refreshInPlace()}>
            Retry
          </Button>
        </div>
      ) : pendingUpdateHash !== null ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/50 px-3 py-1.5 text-xs">
          <span className="min-w-0 truncate text-muted-foreground">Plugin updated</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                useRightPanelStore
                  .getState()
                  .setPluginViewAutoReload(props.threadRef, props.surface.id, true);
                void refreshInPlace();
              }}
            >
              Auto-reload
            </Button>
            <Button size="xs" variant="outline" onClick={() => void refreshInPlace()}>
              Reload
            </Button>
          </div>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <ViewFrame
          key={`${result.viewFingerprint}:${result.contentHash ?? ""}`}
          {...props}
          doc={result}
          onError={setResult}
        />
      </div>
    </div>
  );
}

function ViewFrame({
  threadRef,
  surface,
  visible,
  onSendAppMessage,
  doc,
  onError,
}: Props & { doc: FidePluginViewDocument; onError: (message: string) => void }) {
  const { view, projectId } = doc;
  const { environmentId, threadId } = threadRef;
  const { plugin, viewId } = surface;
  const theme = useHtmlRenderTheme();
  const ask = useAskAgent();
  const navigate = useNavigate();
  const call = useAtomCommand(pluginViewCallCommand, pluginCommandOptions);
  const check = useAtomCommand(pluginViewAccessCommand, pluginCommandOptions);
  const context = view.actions?.includes("context");
  const status = view.actions?.includes("thread.status");
  const thread = useThreadShell(context || status ? threadRef : null);
  const project = useProject(context ? scopeProjectRef(environmentId, projectId) : null);
  const cwd = thread?.worktreePath ?? project?.workspaceRoot ?? null;
  const branch = thread?.branch ?? null;
  const runStatus = thread?.latestRun?.status ?? null;
  const [frameDocument] = useState(() => {
    const proof = randomUUID();
    return {
      proof,
      html: injectMcpAppDocumentBootstrap(injectMcpAppCsp(doc.html, view.csp), proof),
    };
  });
  const { proof } = frameDocument;
  const approvedContext = useRef<Record<string, unknown>>({});
  const authorize = useStableCallback(
    async (action: typeof FidePluginViewAction.Type, targetThreadId?: ThreadId) => {
      const result = await check({
        environmentId,
        input: {
          threadId,
          projectId,
          plugin,
          viewId,
          viewFingerprint: doc.viewFingerprint,
          action,
          ...(targetThreadId ? { targetThreadId } : {}),
        },
      });
      if (result._tag !== "Success") return refuse(failureMessage(result));
    },
  );
  const hostRef = useRef<McpAppHost | null>(null);
  const startOpeningTool = useRef<(() => void) | null>(null);
  const live = useStableCallback(() => ({ theme, visible, ask, call, navigate, onSendAppMessage }));
  const attach = useStableCallback((frame: HTMLIFrameElement) => {
    let disposed = false;
    let busy = false;
    const approve = async (message: string) => {
      if (disposed || busy || !live().visible) return refuse("Open the view and try again.");
      const answer = requestConfirmDialog(`${plugin} / ${view.title}\n\n${message}`);
      if (!answer) return refuse("Could not ask for approval here.");
      busy = true;
      const approved = await answer.finally(() => {
        busy = false;
      });
      if (!approved || disposed || !live().visible) return refuse("Request declined.");
    };
    const run = async (name: string, args: Record<string, unknown>) => {
      const tool = view.tools?.find((t) => t.name === name);
      if (!tool) return refuse("This view did not request that tool.");
      const server = tool.connection;
      const owner = tool.plugin ?? plugin;
      if (disposed || !live().visible) return refuse("Open the view and try again.");
      const outcome = await live().call({
        environmentId,
        input: {
          threadId,
          plugin,
          viewId,
          viewFingerprint: doc.viewFingerprint,
          owner,
          projectId,
          connection: server,
          tool: name,
          arguments: args,
        },
      });
      if (outcome._tag !== "Success") return refuse(failureMessage(outcome));
      return outcome.value;
    };
    const link = attachMcpAppDocumentLink(
      frame,
      proof,
      (data) => host.receive(data),
      () => onError("The plugin document changed or could not connect. Reopen it to continue."),
    );
    const host = makeMcpAppHost({
      app: {
        attachmentId: proof,
        ...(view.csp ? { csp: view.csp } : {}),
        server: plugin,
        tool: viewId,
        resourceUri:
          "resourceUri" in view.source ? view.source.resourceUri : `ui://${plugin}/${viewId}`,
      },
      hostVersion: APP_VERSION,
      post: link.post,
      hostContext: () => ({
        theme: live().theme.appearance,
        styles: { variables: mcpAppStyleVariables(live().theme.variables) },
        displayMode: "inline",
        availableDisplayModes: ["inline"],
        platform: isElectron ? "desktop" : "web",
        containerDimensions: { width: frame.clientWidth, height: frame.clientHeight },
        fide: { visible: live().visible, ...approvedContext.current },
      }),
      callTool: ({ name, arguments: args }) => run(name, args),
      sendMessage: async (prompt, meta) => {
        const action =
          meta && typeof meta === "object" && "work.fide/action" in meta
            ? meta["work.fide/action"]
            : "thread.create";
        if (
          (action !== "thread.create" && action !== "thread.send") ||
          !view.actions?.includes(action)
        )
          return refuse("This view cannot request that message action.");
        if (disposed || !live().visible) return refuse("The view closed.");
        if (action === "thread.send")
          await approve(`Send this message to the agent in this thread?\n\n${prompt}`);
        await authorize(action);
        if (disposed || !live().visible) return refuse("The view closed.");
        if (action === "thread.send") return live().onSendAppMessage(prompt);
        if (!(await live().ask.openDraft({ environmentId, projectId, prompt })))
          return refuse("Could not create a draft.");
      },
      readResource: unsupported,
      openLink: async (url) => {
        if (!view.actions?.includes("thread.open")) return refuse("This view cannot open threads.");
        const target = parseThreadLinkHref(url);
        if (!target || (target.environmentId !== null && target.environmentId !== environmentId))
          return refuse("Choose a thread link in this environment.");
        if (disposed || !live().visible) return refuse("The view closed.");
        await authorize("thread.open", target.threadId);
        if (disposed || !live().visible) return refuse("The view closed.");
        await live().navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams({ environmentId, threadId: target.threadId }),
        });
      },
      updateModelContext: unsupported,
      downloadFile: unsupported,
      requestDisplayMode: async () => "inline",
      onRequestTeardown: () => onError("View closed."),
      onSizeChanged: () => {},
    });
    hostRef.current = host;
    const stopObserving = observeResize(frame, () => host.updateHostContext());
    const opening = view.openingTool;
    if (opening)
      startOpeningTool.current = () => {
        startOpeningTool.current = null;
        void approve(
          `Run ${opening.name} to load this view?\n\n${JSON.stringify(opening.arguments)}`,
        )
          .then(() => run(opening.name, { ...opening.arguments }))
          .then((result) => {
            if (disposed) return;
            if (result.isError) {
              const detail = result.content.find(
                (item) =>
                  item && typeof item === "object" && "type" in item && item.type === "text",
              );
              const reason =
                detail &&
                typeof detail === "object" &&
                "text" in detail &&
                typeof detail.text === "string"
                  ? detail.text
                  : "Check the tool's inputs and connection.";
              onError(`${opening.name} failed: ${reason}`);
              return;
            }
            host.setToolCall({ arguments: opening.arguments, result });
          })
          .catch((e: unknown) => {
            if (!disposed) onError(e instanceof Error ? e.message : "Opening tool failed.");
          });
      };
    return () => {
      startOpeningTool.current = null;
      disposed = true;
      stopObserving();
      link.dispose();
      host.dispose();
      hostRef.current = null;
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- defer the MCP opening request until the restored tab can show its approval dialog and signal visibility changes to the iframe
  useEffect(() => {
    hostRef.current?.updateHostContext();
    if (visible) startOpeningTool.current?.();
  }, [visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recheck access before forwarding changed thread metadata to the document
  useEffect(() => {
    if (!visible || (!context && !status)) return;
    let current = true;
    void Promise.all([
      context ? authorize("context") : undefined,
      status ? authorize("thread.status") : undefined,
    ]).then(
      () => {
        if (!current) return;
        approvedContext.current = {
          ...(context ? { environmentId, threadId, projectId, cwd, branch } : {}),
          ...(status ? { runStatus } : {}),
        };
        hostRef.current?.updateHostContext();
      },
      (e: unknown) => {
        if (current) onError(e instanceof Error ? e.message : "Cannot read thread context.");
      },
    );
    return () => {
      current = false;
    };
  }, [
    visible,
    authorize,
    context,
    status,
    environmentId,
    threadId,
    projectId,
    cwd,
    branch,
    runStatus,
    onError,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the external MCP Apps document with the client theme
  useEffect(() => {
    hostRef.current?.updateHostContext();
  });
  return (
    <iframe
      ref={attach}
      className="size-full border-0"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title={view.title}
      srcDoc={frameDocument.html}
    />
  );
}
