// Adapted from Executor’s workflow-actions, schedules and webhooks views. See LICENSE.
import { ensureLocalApi } from "~/localApi";
import { randomUUID } from "~/lib/utils";
import { useState } from "react";
import * as Schema from "effect/Schema";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { gatewayClient as client } from "../gatewayClient";
import { AppAction, useAppRefresh } from "./AppActions";
import type { CatalogProps } from "./AppCatalog";
import { CodeBlock, AppQuery, AppRead, Empty, JsonDetails, type AppRef } from "./AppRead";
import type { schedule } from "./appSchemas";
import { SchemaSection } from "./tools/tool-schema";

type Access = AppRef & { manage: boolean };
/** The dialog header owns the refresh button for sections that show live data. */
type Live = Pick<ReturnType<typeof useAppRefresh>, "revision" | "saved">;
const statuses: Record<string, string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Waiting",
  paused: "Paused",
  waitingForPause: "Pausing",
  complete: "Complete",
  errored: "Failed",
  terminated: "Terminated",
};
const decodeInput = Schema.decodeOption(Schema.fromJsonString(Schema.Json));
const isObject = Schema.is(Schema.JsonObject);
function InputAction({
  label,
  initial,
  renderAction,
}: {
  label: string;
  initial?: string;
  renderAction: (input: Schema.Json, key: string, renew: () => void) => React.ReactNode;
}) {
  const [draft, setDraft] = useState(initial ?? "{}");
  const [key, setKey] = useState(() => randomUUID());
  const parsed = decodeInput(draft);
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm font-medium">{label}</summary>
      <Textarea
        rows={5}
        aria-label={label + " JSON"}
        spellCheck={false}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setKey(randomUUID());
        }}
      />
      {parsed._tag === "Some" ? (
        renderAction(parsed.value, key, () => setKey(randomUUID()))
      ) : (
        <p role="alert">Enter valid JSON.</p>
      )}
    </details>
  );
}

function ActivityPage<K extends "runs" | "records/calls" | "workflow-runs">({
  workspace,
  app,
  section,
  children,
}: AppRef & {
  section: K;
  children: (page: (typeof import("./appSchemas").sections)[K]["Type"]) => React.ReactNode;
}) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1);
  return (
    <AppRead
      key={cursor ?? ""}
      load={(signal) => client.appSection(workspace, app, section, signal, cursor)}
    >
      {(page) => {
        const next = page.next;
        return (
          <>
            {children(page)}
            {(cursor || next) && (
              <div className="flex justify-between">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!cursor}
                  onClick={() => setHistory(history.slice(0, -1))}
                >
                  Newer
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!next}
                  onClick={() => {
                    if (next) setHistory([...history, next]);
                  }}
                >
                  Older
                </Button>
              </div>
            )}
          </>
        );
      }}
    </AppRead>
  );
}
export function AppWorkflows({
  workspace,
  app,
  catalog,
  version,
}: CatalogProps & { version: string }) {
  const { revision, refresh, saved } = useAppRefresh();
  return (
    <div className="space-y-4">
      <AppQuery atom={catalog.workflows}>
        {(workflows) =>
          workflows.length ? (
            workflows.map((workflow) => (
              <section key={workflow.name} className="space-y-3 rounded-lg border p-4">
                <h3 className="font-medium">{workflow.name}</h3>
                {workflow.description && (
                  <p className="text-muted-foreground">{workflow.description}</p>
                )}
                <SchemaSection
                  schema={workflow.inputSchema}
                  title="Inputs"
                  subtitle="What to provide when starting this workflow"
                  empty="No inputs required."
                  copyLabel="Copy input schema"
                />
                {workflow.outputSchema && (
                  <JsonDetails label="Output schema" value={workflow.outputSchema} />
                )}
                <InputAction
                  label="Start workflow"
                  renderAction={(input, key, renew) => (
                    <AppAction
                      label="Run workflow"
                      confirm={`Run ${workflow.name} using the linked accounts?`}
                      request={() =>
                        client.startWorkflow(workspace, app, {
                          workflow: workflow.name,
                          version,
                          input,
                          key,
                        })
                      }
                      done={() => {
                        renew();
                        saved("Workflow started");
                      }}
                    />
                  )}
                />
              </section>
            ))
          ) : (
            <Empty>
              No workflows in this version. An app manager can define the steps in the app’s source
              and deploy a new version.
            </Empty>
          )
        }
      </AppQuery>
      <div className="flex items-center justify-between">
        <h3>Recent runs</h3>
        <Button variant="outline" size="sm" onClick={refresh}>
          Refresh
        </Button>
      </div>
      <ActivityPage key={revision} workspace={workspace} app={app} section="workflow-runs">
        {(page) =>
          page.items.length ? (
            page.items.map((run) => (
              <section key={run.id} className="space-y-2 rounded-lg border p-4">
                <div className="flex justify-between">
                  <h3>{run.workflow}</h3>
                  {statuses[run.status] ?? run.status}
                </div>
                <p className="text-xs text-muted-foreground">
                  {new Date(run.createdAt).toLocaleString()} · {run.id}
                </p>
                {run.output !== undefined && <JsonDetails label="Result" value={run.output} />}
                {run.error && <p role="alert">{run.error}</p>}
                {run.failure && <JsonDetails label="Failure details" value={run.failure} />}
                {!["complete", "terminated", "errored"].includes(run.status) && (
                  <AppAction
                    label="Stop run"
                    confirm="Stop this workflow? Changes already made will remain."
                    request={() => client.stopWorkflow(workspace, app, run.id)}
                    done={() => saved("Stop requested")}
                  />
                )}
              </section>
            ))
          ) : (
            <Empty>No workflow runs.</Empty>
          )
        }
      </ActivityPage>
    </div>
  );
}

function ScheduleActions({
  workspace,
  app,
  copy,
  name,
  scope,
  declared,
  saved,
}: AppRef & {
  copy: typeof schedule.Type | undefined;
  name: string;
  scope: "app" | "user";
  declared: boolean;
  saved: (title: string) => void;
}) {
  const [mode, setMode] = useState<"automatic" | "browser">(copy?.approvalMode ?? "automatic");
  const enabled = copy?.enabled ?? false;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {scope === "user" && (
        <label className="text-xs">
          <input
            type="checkbox"
            checked={mode === "browser"}
            onChange={(e) => setMode(e.target.checked ? "browser" : "automatic")}
          />{" "}
          Review approvals in browser
        </label>
      )}
      {copy && mode !== copy.approvalMode && (
        <AppAction
          label="Save approval mode"
          request={() =>
            client.scheduleAction(workspace, app, name, {
              id: copy.id,
              enabled,
              approvalMode: mode,
            })
          }
          done={() => saved("Approval mode saved")}
        />
      )}
      {(declared || enabled) && (
        <AppAction
          label={enabled ? "Pause" : "Enable"}
          confirm={
            enabled
              ? "Pause this schedule?"
              : `Enable ${name} for ${scope === "app" ? "the whole app" : "your account"}?`
          }
          request={() =>
            client.scheduleAction(
              workspace,
              app,
              name,
              enabled && copy
                ? { id: copy.id, enabled: false, approvalMode: copy.approvalMode }
                : { scope, enabled: true, approvalMode: mode },
            )
          }
          done={() => saved(enabled ? "Schedule paused" : "Schedule enabled")}
        />
      )}
      {copy && (
        <>
          <AppAction
            label="Run now"
            disabled={
              !declared ||
              !enabled ||
              copy.activeRun !== null ||
              !!copy.reconnectAccount ||
              !!copy.accountRequired
            }
            confirm="Run this schedule now?"
            request={() =>
              client.scheduleAction(workspace, app, name, { id: copy.id, operation: "run" })
            }
            done={() => saved("Run requested")}
          />
          <AppAction
            label="Remove"
            confirm="Remove this saved schedule?"
            request={() =>
              client.scheduleAction(workspace, app, name, { id: copy.id, operation: "delete" })
            }
            done={() => saved("Schedule removed")}
          />
        </>
      )}
    </div>
  );
}

export function AppSchedules({ workspace, app, manage, revision, saved }: Access & Live) {
  return (
    <div className="space-y-3">
      <AppRead
        key={revision}
        load={(signal) => client.appSection(workspace, app, "schedules", signal)}
      >
        {(rows) => (
          <AppRead
            load={(signal) => client.appSection(workspace, app, "schedules/definitions", signal)}
          >
            {(definitions) => {
              const entries = definitions.map((def) => ({
                name: def.name,
                scope: def.scope ?? ("user" as const),
                tool: def.tool,
                timing: def.timing,
                copy:
                  def.settings ??
                  rows.find(
                    (r) => r.name === def.name && (r.actor === null) === (def.scope === "app"),
                  ),
                declared: true,
              }));
              for (const row of rows)
                if (!entries.some((e) => e.copy?.id === row.id))
                  entries.push({
                    name: row.name,
                    scope: row.actor === null ? "app" : "user",
                    tool: "No longer declared",
                    timing: row.timing,
                    copy: row,
                    declared: false,
                  });
              return entries.length ? (
                entries.map(({ name, scope, copy, tool, timing, declared }) => (
                  <section key={copy?.id ?? name} className="space-y-2 rounded-lg border p-4">
                    <div className="flex justify-between">
                      <h3>{name}</h3>
                      {copy?.enabled
                        ? copy.reconnectAccount
                          ? "Reconnect account"
                          : copy.accountRequired
                            ? "Account needed"
                            : "Enabled"
                        : "Paused"}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {scope === "app" ? "App schedule" : "Your schedule"} · {tool}
                    </p>
                    {copy?.enabled &&
                      copy.nextAt &&
                      !copy.reconnectAccount &&
                      !copy.accountRequired && (
                        <p>Next run · {new Date(copy.nextAt).toLocaleString()}</p>
                      )}
                    <p className="text-sm">
                      {timing.kind === "cron"
                        ? `${timing.calendar.expression} · ${timing.calendar.timezone}`
                        : timing.milliseconds % 3600000 === 0
                          ? `Every ${timing.milliseconds / 3600000} h`
                          : `Every ${timing.milliseconds / 60000} min`}
                    </p>
                    {(scope === "user" || manage) && (
                      <ScheduleActions
                        {...{ workspace, app, name, scope, copy, declared, saved }}
                      />
                    )}
                  </section>
                ))
              ) : (
                <Empty>
                  No schedules in this version. An app manager can define what runs and when in the
                  app’s source. New schedules start paused after deployment.
                </Empty>
              );
            }}
          </AppRead>
        )}
      </AppRead>
    </div>
  );
}

export function AppWebhooks({ workspace, app, manage, revision, saved }: Access & Live) {
  return (
    <div className="space-y-4" key={revision}>
      <AppRead load={(signal) => client.appSection(workspace, app, "webhook-definitions", signal)}>
        {(defs) =>
          defs.length ? (
            defs.map((def) => (
              <section key={def.name} className="space-y-2 rounded-lg border p-4">
                <h3>
                  {def.name} · {def.account}
                </h3>
                <JsonDetails label="Configuration schema" value={def.configSchema} />
                {manage && (
                  <NewWebhook workspace={workspace} app={app} name={def.name} saved={saved} />
                )}
              </section>
            ))
          ) : (
            <Empty>No webhook definitions.</Empty>
          )
        }
      </AppRead>
      <h3>Sources</h3>
      <AppRead load={(signal) => client.appSection(workspace, app, "webhook-sources", signal)}>
        {(sources) =>
          sources.length ? (
            sources.map((source) => (
              <section key={source.id} className="space-y-2 rounded-lg border p-4">
                <h3>
                  {source.label} · {source.status}
                </h3>
                {manage && (
                  <InputAction
                    label="Configure source"
                    initial={JSON.stringify(source.config, null, 2)}
                    renderAction={(config) =>
                      isObject(config) ? (
                        <AppAction
                          label="Save configuration"
                          request={() =>
                            client.configureWebhookSource(workspace, app, source.account, config)
                          }
                          done={() => saved("Source configured")}
                        />
                      ) : (
                        <p>Enter a JSON object.</p>
                      )
                    }
                  />
                )}
              </section>
            ))
          ) : (
            <Empty>Link a source account to set up a webhook.</Empty>
          )
        }
      </AppRead>
      <h3>Subscriptions</h3>
      <AppRead load={(signal) => client.appSection(workspace, app, "webhooks", signal)}>
        {(rows) =>
          rows.length ? (
            rows.map((row) => (
              <section key={row.id} className="space-y-2 rounded-lg border p-4">
                <div className="flex justify-between">
                  {row.name}
                  <span>{row.status}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {new Date(row.createdAt).toLocaleString()}
                </p>
                {manage && row.status !== "stopped" && (
                  <div className="flex gap-2">
                    {row.status === "setup-required" || row.status === "disabled" ? (
                      <AppAction
                        label={
                          row.status === "disabled"
                            ? "Finish removal in browser"
                            : "Complete setup in browser"
                        }
                        request={() => client.webhookSetup(workspace, app, row.id)}
                        done={async ({ url }) => {
                          const target = URL.canParse(url) ? new URL(url) : null;
                          if (target?.protocol !== "https:" || target.username || target.password)
                            throw new Error("Invalid webhook setup URL.");
                          try {
                            await ensureLocalApi().shell.openExternal(target.href);
                          } catch {
                            throw new Error("Could not open the webhook setup page.");
                          }
                        }}
                      />
                    ) : (
                      row.status !== "active" && (
                        <AppAction
                          label="Retry setup"
                          request={() => client.webhookAction(workspace, app, row.id, "reconcile")}
                          done={() => saved("Webhook refreshed")}
                        />
                      )
                    )}
                    {row.status !== "disabled" && row.status !== "stopping" && (
                      <AppAction
                        label="Remove"
                        confirm="Remove this webhook subscription?"
                        request={() => client.webhookAction(workspace, app, row.id, "remove")}
                        done={() => saved("Removal requested")}
                      />
                    )}
                  </div>
                )}
              </section>
            ))
          ) : (
            <Empty>No subscriptions.</Empty>
          )
        }
      </AppRead>
    </div>
  );
}

const readActions = Schema.decodeUnknownOption(
  Schema.Struct({ actions: Schema.Array(Schema.Literals(["cancel", "rerun"])) }),
);
function RecordDetail({
  saved,
  workspace,
  app,
  id,
  kind,
}: AppRef & {
  saved?: ((title: string) => void) | undefined;
  id: string;
  kind: "runs" | "records/traces";
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide details" : "View details"}
      </Button>
      {open && (
        <AppRead load={(signal) => client.recordDetails(workspace, app, kind, id, signal)}>
          {(data) => {
            const actions = readActions(data);
            return (
              <div className="space-y-2">
                {kind === "runs" && actions._tag === "Some" && (
                  <div className="flex gap-2">
                    {saved &&
                      actions.value.actions.map((action) => (
                        <AppAction
                          key={action}
                          label={action === "cancel" ? "Cancel run" : "Run again"}
                          confirm={
                            action === "cancel"
                              ? "Cancel this run? Completed changes will remain."
                              : "Run again on the current version? Completed steps may repeat."
                          }
                          request={() => client.runAction(workspace, app, id, action)}
                          done={(result) => saved(result.note)}
                        />
                      ))}
                  </div>
                )}
                <CodeBlock text={JSON.stringify(data, null, 2)} />
              </div>
            );
          }}
        </AppRead>
      )}
    </div>
  );
}

export function AppRecords({
  workspace,
  app,
  manage,
  view,
  revision,
  saved,
}: Access & Live & { view: "Runs" | "Calls" }) {
  return (
    <div className="space-y-3">
      {view === "Runs" ? (
        <ActivityPage key={revision} workspace={workspace} app={app} section="runs">
          {(page) =>
            page.runs.length ? (
              page.runs.map((run) => (
                <section className="space-y-2 rounded-lg border p-3" key={run.run}>
                  <div className="flex justify-between">
                    {run.name}
                    <span>{run.status}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {new Date(run.startedAt).toLocaleString()}
                  </p>
                  <RecordDetail
                    workspace={workspace}
                    app={app}
                    id={run.run}
                    kind="runs"
                    saved={manage ? saved : undefined}
                  />
                </section>
              ))
            ) : (
              <Empty>No runs yet.</Empty>
            )
          }
        </ActivityPage>
      ) : (
        <ActivityPage key={revision} workspace={workspace} app={app} section="records/calls">
          {(page) =>
            page.calls.length ? (
              page.calls.map((call) => (
                <section className="space-y-2 rounded-lg border p-3" key={call.id}>
                  <div className="flex justify-between">
                    {call.name ?? call.kind}
                    <span>{call.outcome}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {new Date(call.startedAt).toLocaleString()} · {call.durationMs} ms {call.caller}
                  </p>
                  {call.trace && (
                    <RecordDetail
                      workspace={workspace}
                      app={app}
                      id={call.trace}
                      kind="records/traces"
                    />
                  )}
                </section>
              ))
            ) : (
              <Empty>No calls yet.</Empty>
            )
          }
        </ActivityPage>
      )}
    </div>
  );
}

function NewWebhook({
  workspace,
  app,
  name,
  saved,
}: AppRef & { name: string; saved: (title: string) => void }) {
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState("");
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(!open)}>
        {open ? "Cancel" : "New subscription"}
      </Button>
      {open && (
        <AppRead load={(signal) => client.appSection(workspace, app, "webhook-sources", signal)}>
          {(sources) =>
            sources.length ? (
              <div className="space-y-2">
                <select
                  aria-label="Source account"
                  className="rounded border bg-background p-2"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                >
                  <option value="">Choose a source account</option>
                  {sources.map((source) => (
                    <option key={source.id} value={source.account}>
                      {source.label}
                    </option>
                  ))}
                </select>
                {account && (
                  <InputAction
                    key={account}
                    label="Subscription configuration"
                    renderAction={(config, key) => (
                      <AppAction
                        label="Create subscription"
                        confirm={`Subscribe to ${name} using this account?`}
                        request={() =>
                          client.createWebhook(workspace, app, {
                            sourceAccount: account,
                            name,
                            config,
                            key,
                          })
                        }
                        done={() => saved("Subscription created")}
                      />
                    )}
                  />
                )}
              </div>
            ) : (
              <Empty>Link a source account first.</Empty>
            )
          }
        </AppRead>
      )}
    </>
  );
}
