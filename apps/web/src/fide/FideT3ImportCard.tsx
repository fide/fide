import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type FideT3ImportRunResult,
  type ProjectId,
  WS_METHODS,
} from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { reviewedProjects, importCounts, selection } from "./t3ImportState";

const available = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:t3-import:available",
  tag: WS_METHODS.fideT3ImportAvailable,
  idleTtlMs: 0,
});
const scan = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:t3-import:scan",
  tag: WS_METHODS.fideT3ImportScan,
  idleTtlMs: 0,
});
const run = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-command:t3-import:run",
  tag: WS_METHODS.fideT3ImportRun,
});

interface Props {
  environmentId: EnvironmentId;
  label: string;
  welcome: boolean;
  disabled?: boolean;
  onImported?: () => void;
}

export function FideT3ImportCard(props: Props) {
  const { environmentId, label } = props;
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (c) => c?.environment.capabilities.fideT3Import === true,
  );
  const admin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const files = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const query = useEnvironmentQuery(
    supported && admin && files && read && operate ? available({ environmentId, input: {} }) : null,
  );
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!supported || !admin || !files || !read || !operate) return null;
  if (query.error)
    return (
      <div className="my-3 text-sm text-destructive">
        {query.error}{" "}
        <Button variant="outline" size="xs" onClick={query.refresh}>
          Retry
        </Button>
      </div>
    );
  if (!query.data) return null;
  return (
    <div className="my-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">Import from T3 Code</div>
        <p className="break-words text-xs text-muted-foreground">
          Copy projects and conversations from {label}. T3 Code stays unchanged.
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={props.disabled} onClick={() => setOpen(true)}>
        Choose projects
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
      >
        <DialogPopup className="max-w-xl">
          {open && (
            <Picker
              {...props}
              key={environmentId}
              busy={busy}
              setBusy={setBusy}
              close={() => setOpen(false)}
            />
          )}
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function Picker({
  environmentId,
  label,
  welcome,
  busy,
  setBusy,
  onImported,
  close,
}: Props & { busy: boolean; setBusy: (value: boolean) => void; close: () => void }) {
  const query = useEnvironmentQuery(scan({ environmentId, input: {} }));
  const execute = useAtomCommand(run, { reportFailure: false, reportDefect: false });
  const [chosen, setChosen] = useState<ReadonlySet<ProjectId> | null>(null);
  const [enable, setEnable] = useState(welcome);
  const [result, setResult] = useState<FideT3ImportRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const groupsOff = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.threadGroupsEnabled === false,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const projects = reviewedProjects(query, error);
  const eligible = projects.filter((p) => p.eligible > 0);
  const all = new Set(eligible.map((p) => p.sourceProjectId));
  const selected = chosen ?? all;
  const { input, offerGroups, count } = selection(
    projects,
    selected,
    canChange && groupsOff,
    enable,
  );
  const counts = importCounts(result?.projects ?? projects);
  async function confirm() {
    if (!input || busy || !query.data || !query.isSuccess) return;
    setBusy(true);
    setError(null);
    const outcome = await execute({
      environmentId,
      input,
    });
    setBusy(false);
    if (outcome._tag === "Success") {
      setResult(outcome.value);
      onImported?.();
    } else {
      const failure = squashAtomCommandFailure(outcome);
      setError(
        failure instanceof Error
          ? failure.message
          : "Import interrupted. Rescan to see which threads were copied.",
      );
      onImported?.();
    }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Import from T3 Code</DialogTitle>
        <DialogDescription>
          Copy user and assistant messages into {label}. Attachments, plans, tools and credentials
          stay in T3 Code. Anyone with project access can read the copies. Replies start independent
          sessions.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-3 text-sm">
          {!result && !query.isPending && (query.error || error) ? (
            <div role="alert" className="text-destructive">
              {error ?? query.error}
            </div>
          ) : null}
          {query.isPending ? (
            <p role="status">Reading T3 Code projects…</p>
          ) : result ? (
            <p role="status">
              Imported {counts.imported} {counts.imported === 1 ? "thread" : "threads"}.
            </p>
          ) : query.isSuccess && !error && eligible.length === 0 ? (
            <p>No new threads to import.</p>
          ) : null}
          {!result &&
            projects.map(
              (p) =>
                p.missingPaths.length > 0 && (
                  <p key={p.sourceProjectId} className="break-all">
                    {p.title} · {p.unavailable} skipped. Unavailable folders:{" "}
                    {p.missingPaths.join(", ")}
                  </p>
                ),
            )}
          {!result && !query.isPending && !error && !query.error && eligible.length > 0 ? (
            <>
              <Button
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() =>
                  setChosen(
                    eligible.every((p) => selected.has(p.sourceProjectId)) ? new Set() : all,
                  )
                }
              >
                {eligible.every((p) => selected.has(p.sourceProjectId))
                  ? "Clear selection"
                  : "Select all"}
              </Button>
              <div className="max-h-[35vh] divide-y overflow-y-auto">
                {eligible.map((p) => (
                  <label key={p.sourceProjectId} className="flex items-start gap-3 py-2">
                    <Checkbox
                      disabled={busy}
                      checked={selected.has(p.sourceProjectId)}
                      onCheckedChange={(checked) => {
                        const next = new Set(selected);
                        if (checked) next.add(p.sourceProjectId);
                        else next.delete(p.sourceProjectId);
                        setChosen(next);
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{p.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {p.workspaceRoot}
                      </span>
                      {p.worktrees > 0 && (
                        <span className="block text-xs">
                          {p.worktrees} using shared worktrees. Both apps edit the same files.
                          Removing a worktree affects both.
                        </span>
                      )}
                      {providers &&
                        p.providerIds
                          .filter(
                            (id) =>
                              !providers.some(
                                (provider) =>
                                  provider.instanceId === id &&
                                  provider.enabled &&
                                  provider.installed &&
                                  provider.status === "ready",
                              ),
                          )
                          .map((id) => (
                            <span key={id} className="block text-xs">
                              Provider {id} isn’t ready. Configure it or choose another before
                              replying.
                            </span>
                          ))}
                      {p.groups.length > 0 && (
                        <span className="block truncate text-xs text-muted-foreground">
                          Groups · {p.groups.map((g) => g.name).join(", ")}
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {p.eligible} {p.eligible === 1 ? "thread" : "threads"}
                    </span>
                  </label>
                ))}
              </div>
              {offerGroups && (
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={enable}
                    disabled={busy}
                    onCheckedChange={(value) => setEnable(Boolean(value))}
                  />
                  Enable Thread groups for this environment
                </label>
              )}
            </>
          ) : null}
          {counts.unreadable > 0 && (
            <p>{counts.unreadable} skipped because their conversation history could not be read.</p>
          )}
          {result && counts.unavailable > 0 && (
            <p>{counts.unavailable} skipped because folders are unavailable.</p>
          )}
          {counts.alreadyImported > 0 && <p>{counts.alreadyImported} already imported.</p>}
          {counts.active > 0 && (
            <p>{counts.active} busy. Try again after the current turns finish.</p>
          )}
          {counts.ambiguous > 0 && (
            <p>
              {counts.ambiguous} skipped because they overlap with previously imported sessions.
            </p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" disabled={busy} onClick={close}>
          {result ? "Done" : "Close"}
        </Button>
        {!result && !query.isPending && (query.error || error) ? (
          <Button
            disabled={busy}
            onClick={() => {
              setError(null);
              query.refresh();
            }}
          >
            Retry
          </Button>
        ) : !result && eligible.length > 0 ? (
          <Button disabled={busy || !input || query.isPending} onClick={() => void confirm()}>
            {busy ? "Importing…" : `Import ${count} ${count === 1 ? "thread" : "threads"}`}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
