import { agentSourcesForFolder, t3ThreadsForFolder } from "./previousConversations";
import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { agentSessionScan } from "~/state/agentSessions";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import {
  FideImportSources,
  FideOtherMachineT3Hint,
  useImportAvailability,
} from "./FideImportSources";
import { FideT3Picker, t3Scan } from "./FideT3ImportCard";
import {
  folderReviewSource,
  closeFideImport,
  importRequest,
  type ImportRequest,
} from "./importActions";
import { canChooseCustomT3Home, shouldShowOtherMachineT3Hint } from "./t3ImportState";

const AgentPicker = lazy(() => import("./FideAgentPicker"));

export function FideImportDialog() {
  const request = useAtomValue(importRequest);
  return request ? <ImportDialog request={request} /> : null;
}

function ImportDialog({ request }: { request: ImportRequest }) {
  const { environmentId, workspaceRoot } = request;
  const { environments } = useEnvironments();
  const environment = environments.find((e) => e.environmentId === environmentId);
  const { canImport, canCheckT3, t3, query, checkingT3 } = useImportAvailability(environmentId);
  const [source, choose] = useState(request.source);
  const [customFolderMode, setCustomFolderMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const allowCustom = canChooseCustomT3Home(request.allowCustomT3Home, canCheckT3);
  const showOtherMachineHint = shouldShowOtherMachineT3Hint({
    checked: canCheckT3,
    isSuccess: query.isSuccess,
    data: query.data,
    error: query.error,
  });
  const checkFolder = canImport && source === "choose" && !!workspaceRoot;
  const local = useEnvironmentQuery(
    checkFolder && t3 ? t3Scan({ environmentId, input: {} }) : null,
  );
  const agents = useEnvironmentQuery(
    checkFolder ? agentSessionScan({ environmentId, input: {} }) : null,
  );
  const showT3 = t3 && (!workspaceRoot || t3ThreadsForFolder(local.data, workspaceRoot) > 0);
  const showAgents =
    !workspaceRoot ||
    (agents.data !== null &&
      agentSourcesForFolder(agents.data, workspaceRoot, Date.parse(agents.data.scannedAt)).length >
        0);
  const loading = checkingT3 || query.isPending || local.isPending || agents.isPending;
  const failed = [query, local, agents].filter((q) => q.error);
  // Pin the choice before the picker refreshes its own scan.
  if (
    checkFolder &&
    !loading &&
    failed.length === 0 &&
    agents.isSuccess &&
    (!t3 || local.isSuccess)
  ) {
    const only = folderReviewSource(showT3, showAgents);
    if (only !== "choose") choose(only);
  }
  const unavailable = !environment || !canImport;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && (!busy || unavailable)) closeFideImport();
      }}
    >
      <DialogPopup className="max-w-xl">
        {environment && canImport && source === "agents" ? (
          <Suspense
            fallback={
              <DialogHeader>
                <DialogTitle>Loading agent history…</DialogTitle>
              </DialogHeader>
            }
          >
            <AgentPicker
              request={request}
              label={environment.label}
              busy={busy}
              setBusy={setBusy}
            />
          </Suspense>
        ) : environment && canImport && source === "t3" && (t3 || allowCustom) ? (
          <FideT3Picker
            environmentId={environmentId}
            label={environment.label}
            workspaceRoot={workspaceRoot}
            welcome={request.welcome === true}
            allowCustomT3Home={allowCustom}
            initialCustomFolder={customFolderMode || !t3}
            defaultAvailable={t3}
            busy={busy}
            setBusy={setBusy}
            close={closeFideImport}
            onImported={() =>
              appAtomRegistry.refresh(agentSessionScan({ environmentId, input: {} }))
            }
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Import projects and conversations</DialogTitle>
              <DialogDescription>
                {unavailable
                  ? "This environment is unavailable or you no longer have permission to import."
                  : (workspaceRoot ?? environment?.label)}
              </DialogDescription>
            </DialogHeader>
            {!unavailable && (
              <DialogPanel>
                {loading ? (
                  <p role="status">Checking import sources…</p>
                ) : (
                  <>
                    {failed.map((q) => (
                      <p role="alert" key={q.error} className="text-sm text-destructive">
                        {q.error}{" "}
                        <Button variant="outline" size="xs" onClick={q.refresh}>
                          Retry
                        </Button>
                      </p>
                    ))}
                    {source === "t3" ? (
                      !failed.length && <p>T3 Code history is unavailable.</p>
                    ) : showT3 || showAgents ? (
                      <>
                        <FideImportSources
                          t3={showT3}
                          agents={showAgents}
                          choose={(next) => {
                            setCustomFolderMode(false);
                            choose(next);
                          }}
                        />
                        {allowCustom ? (
                          <div className="pt-2">
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => {
                                setCustomFolderMode(true);
                                choose("t3");
                              }}
                            >
                              {showT3
                                ? "Choose a different T3 Code folder…"
                                : "Choose a T3 Code folder…"}
                            </Button>
                          </div>
                        ) : null}
                        {showOtherMachineHint ? <FideOtherMachineT3Hint className="pt-3" /> : null}
                      </>
                    ) : (
                      !failed.length && (
                        <div className="space-y-3">
                          <p>No matching conversations found.</p>
                          {allowCustom ? (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => {
                                setCustomFolderMode(true);
                                choose("t3");
                              }}
                            >
                              Choose a T3 Code folder…
                            </Button>
                          ) : null}
                          {showOtherMachineHint ? <FideOtherMachineT3Hint /> : null}
                        </div>
                      )
                    )}
                  </>
                )}
              </DialogPanel>
            )}
            <DialogFooter variant="bare">
              <Button variant="outline" onClick={closeFideImport}>
                Close
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
