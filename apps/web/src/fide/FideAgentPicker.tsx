import {
  ProviderDriverKind,
  type AgentSessionSource,
  type EnvironmentMachineKind,
} from "@t3tools/contracts";
import { useRef, useState } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { useProjectImport } from "~/components/onboarding/WelcomePage";
import { Button } from "~/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "~/components/ui/dialog";
import { useProjectScans } from "~/onboarding/useProjectScans";
import type { WelcomeImportSelection } from "~/onboarding/welcomeState";

import { closeFideImport, matchesImportFolder, type ImportRequest } from "./importActions";

import { FideImportWorkspace } from "./FideImportWorkspace";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Checkbox } from "~/components/ui/checkbox";
import { plural } from "./t3ImportState";
const agentNames: Record<AgentSessionSource, string> = {
  codex: "Codex",
  claudeAgent: "Claude Code",
  pi: "Pi",
};
export default function FideAgentPicker({
  request,
  label,
  machineKind,
  busy,
  setBusy,
  onBack,
}: {
  request: ImportRequest;
  label: string;
  machineKind: EnvironmentMachineKind;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onBack?: (() => void) | undefined;
}) {
  const scans = useProjectScans([request.environmentId]);
  const scan = scans[0]!;
  const [selection, setSelection] = useState<WelcomeImportSelection>({
    knownKeys: [],
    keys: [],
    optedOut: true,
  });
  const [result, setResult] = useState<{ count: number; warning: string | undefined } | null>(null);
  const holdPageRef = useRef(false);
  const projectImport = useProjectImport({
    scans,
    importSelection: selection,
    onImportSelectionChange: setSelection,
    isImporting: busy,
    setIsImporting: setBusy,
    holdPageRef,
    onDone: async (_project, warning, count) => {
      setResult({ count: count ?? 0, warning });
      setBusy(false);
      scan.refresh();
      return true;
    },
  });
  const candidates = projectImport.candidates.filter((c) =>
    matchesImportFolder(c.path, request.workspaceRoot),
  );
  // Upstream selects recent projects by default. Only submit folders explicitly reviewed here.
  const selectedKeys = new Set(selection.keys);
  const selected = candidates.filter((c) => selectedKeys.has(c.key));
  const choose = (keys: ReadonlySet<string>) =>
    projectImport.setSelectedKeys(keys, { optedOut: keys.size === 0 });
  const canSubmit =
    !busy && !scan.isPending && !scan.error && projectImport.canWrite && selected.length > 0;
  const [search, setSearch] = useState("");
  if (!result && !scan.error && scan.data) {
    const query = search.trim().toLowerCase();
    const visible = candidates.filter((c) =>
      [c.title, c.path, ...c.sources.map((source) => agentNames[source])].some((value) =>
        value.toLowerCase().includes(query),
      ),
    );
    const all = selected.length === candidates.length;
    const count = (items: typeof candidates) =>
      items.reduce((total, c) => total + c.threadCount, 0);
    return (
      <FideImportWorkspace
        title="Import agent history"
        label={label}
        machineKind={machineKind}
        unit="folder"
        total={candidates.length}
        threads={count(candidates)}
        selected={selected.length}
        selectedThreads={count(selected)}
        onBack={busy ? undefined : onBack}
        updatedAt={Date.parse(scan.data.scannedAt)}
        refreshing={scan.isPending}
        onRefresh={busy ? undefined : scan.refresh}
        search={search}
        onSearch={setSearch}
        placeholder="Search folders or agents"
        options={
          <>
            <section className="space-y-2 border-t pt-3">
              <h3 className="font-medium">Sources</h3>
              {[...new Set(candidates.flatMap((c) => c.sources))].map((source) => (
                <div key={source} className="flex items-center gap-2">
                  <ProviderInstanceIcon
                    driverKind={ProviderDriverKind.make(source)}
                    displayName={agentNames[source]}
                    iconClassName="size-4"
                  />
                  {agentNames[source]}
                </div>
              ))}
              <p className="text-muted-foreground">
                Each folder includes threads from all its agents.
              </p>
            </section>
            {scan.data.truncated && <p>The scan reached its limit. Some folders may be missing.</p>}
          </>
        }
        toolbar={
          <Button
            variant="ghost"
            size="xs"
            disabled={busy || scan.isPending || !visible.length}
            onClick={() => choose(new Set(!query && all ? [] : visible.map((c) => c.key)))}
          >
            {query
              ? "Select only matches"
              : all && selected.length
                ? "Clear selection"
                : "Select all"}
          </Button>
        }
        actions={
          <>
            <Button variant="ghost" disabled={busy} onClick={closeFideImport}>
              Cancel
            </Button>
            <Button disabled={!canSubmit} onClick={() => void projectImport.runImport(selected)}>
              {busy
                ? "Importing…"
                : selected.length
                  ? "Import " + plural(selected.length, "folder")
                  : "Import"}
            </Button>
          </>
        }
      >
        {projectImport.visibleImportError && (
          <p role="alert" className="p-3 text-destructive">
            {projectImport.visibleImportError}
          </p>
        )}
        {!visible.length && <p className="p-3 text-muted-foreground">No matching folders.</p>}
        <fieldset className="min-w-0 divide-y" disabled={busy || scan.isPending}>
          {visible.map((c) => (
            <label
              className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2.5 hover:bg-muted/40"
              key={c.key}
            >
              <Checkbox
                checked={selectedKeys.has(c.key)}
                onCheckedChange={(checked) => {
                  const keys = new Set(selected.map((item) => item.key));
                  if (checked) keys.add(c.key);
                  else keys.delete(c.key);
                  choose(keys);
                }}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{c.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{c.path}</span>
              </span>
              {c.sources.map((source) => (
                <span key={source} role="img" aria-label={agentNames[source]}>
                  <ProviderInstanceIcon
                    driverKind={ProviderDriverKind.make(source)}
                    displayName={agentNames[source]}
                    iconClassName="size-3.5"
                  />
                </span>
              ))}
              <span className="text-xs tabular-nums text-muted-foreground">
                {plural(c.threadCount, "thread")}
              </span>
            </label>
          ))}
        </fieldset>
      </FideImportWorkspace>
    );
  }
  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center gap-2 pr-6">
          <DialogTitle>Import agent history</DialogTitle>
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground">
            <EnvironmentMachineIcon
              aria-hidden
              kind={machineKind}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">{label}</span>
          </span>
        </div>
        <DialogDescription>
          Import threads from Claude Code, Codex and Pi on{" "}
          <span className="font-medium text-foreground">{label}</span>. Anyone with access to these
          projects can read the imported threads.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-3 text-sm">
          {result ? (
            <p role={result.warning ? "alert" : "status"}>
              {result.warning ||
                `Imported ${result.count} ${result.count === 1 ? "thread" : "threads"}.`}
            </p>
          ) : scan.isPending ? (
            <p role="status">Looking for threads…</p>
          ) : scan.error ? (
            <p role="alert" className="text-destructive">
              {scan.error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        {onBack && !result ? (
          <Button variant="ghost" className="mr-auto" disabled={busy} onClick={onBack}>
            Back
          </Button>
        ) : null}
        <Button variant="outline" disabled={busy} onClick={closeFideImport}>
          {result ? "Done" : "Close"}
        </Button>
        {result?.warning || (!result && scan.error) ? (
          <Button
            disabled={busy || scan.isPending}
            onClick={() => {
              setResult(null);
              scan.refresh();
            }}
          >
            Retry
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
