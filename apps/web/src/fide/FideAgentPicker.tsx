import { useRef, useState } from "react";

import { ImportCandidateList, useProjectImport } from "~/components/onboarding/WelcomePage";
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

export default function FideAgentPicker({
  request,
  label,
  busy,
  setBusy,
}: {
  request: ImportRequest;
  label: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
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
  const selected = candidates.filter((c) => selection.keys.includes(c.key));
  const choose = (keys: ReadonlySet<string>) =>
    projectImport.setSelectedKeys(keys, { optedOut: keys.size === 0 });
  const canSubmit =
    !busy && !scan.isPending && !scan.error && projectImport.canWrite && selected.length > 0;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Import agent history</DialogTitle>
        <DialogDescription>
          Import conversations from Claude Code, Codex and Pi on {label}. Anyone with access to
          these projects can read the imported conversations.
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
            <p role="status">Looking for conversations…</p>
          ) : scan.error ? (
            <p role="alert" className="text-destructive">
              {scan.error}
            </p>
          ) : !candidates.length ? (
            <p>No matching conversations found.</p>
          ) : (
            <fieldset disabled={busy} className="min-w-0">
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  choose(
                    new Set(
                      selected.length === candidates.length ? [] : candidates.map((c) => c.key),
                    ),
                  )
                }
              >
                {selected.length === candidates.length ? "Clear selection" : "Select all"}
              </Button>
              <div className="max-h-[40vh] overflow-y-auto">
                <ImportCandidateList
                  candidates={candidates}
                  selectedKeys={new Set(selection.keys)}
                  onSelectionChange={choose}
                />
              </div>
            </fieldset>
          )}
          {!result && scan.data?.truncated && (
            <p>The scan reached its limit. Some folders may be missing.</p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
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
        ) : !result && candidates.length > 0 ? (
          <Button disabled={!canSubmit} onClick={() => void projectImport.runImport(selected)}>
            {busy
              ? "Importing…"
              : `Import from ${selected.length} ${selected.length === 1 ? "folder" : "folders"}`}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
