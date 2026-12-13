import { agentSourcesForFolder, t3ThreadsForFolder } from "./previousConversations";
import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { lazy, Suspense, useState } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { settingsScopeEnvironmentLabel } from "~/components/settings/settingsScopeAxis";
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
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { agentSessionScan } from "~/state/agentSessions";
import { useEnvironments, type EnvironmentPresentation } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import {
  FideImportSources,
  FideOtherMachineT3Hint,
  useImportAvailability,
} from "./FideImportSources";
import { FideT3Picker, t3Scan, useImportableEnvironments } from "./FideT3ImportCard";
import {
  canSwitchImportEnvironment,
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

function EnvironmentOptionLabel({
  environment,
  environments,
}: {
  readonly environment: EnvironmentPresentation;
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <EnvironmentMachineIcon
        aria-hidden
        kind={resolveEnvironmentMachineKind(environment.serverConfig)}
        className="size-3.5 shrink-0"
      />
      <span className="min-w-0 truncate">
        {settingsScopeEnvironmentLabel(environment, environments)}
      </span>
    </span>
  );
}

function ImportDialog({ request }: { request: ImportRequest }) {
  const { workspaceRoot } = request;
  const { environments } = useEnvironments();
  const [environmentId, setEnvironmentId] = useState(request.environmentId);
  const connectedEnvironments = environments.filter(
    (candidate) => candidate.connection.phase === "connected" && candidate.serverConfig !== null,
  );
  const importableEnvironments = useImportableEnvironments(connectedEnvironments);
  const canSwitchEnvironment = canSwitchImportEnvironment(
    request,
    environmentId,
    importableEnvironments.map((candidate) => candidate.environmentId),
  );
  const environment = environments.find((e) => e.environmentId === environmentId);
  const environmentLabel = environment
    ? settingsScopeEnvironmentLabel(environment, environments)
    : "";
  const machineKind = resolveEnvironmentMachineKind(environment?.serverConfig ?? null);
  const { canImport, canCheckT3, t3, query, checkingT3 } = useImportAvailability(environmentId);
  const [source, choose] = useState(request.source);
  const [enteredFromChooser, setEnteredFromChooser] = useState(false);
  const [customFolderMode, setCustomFolderMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const allowCustom = canChooseCustomT3Home(request.allowCustomT3Home, canCheckT3);
  const onBack = enteredFromChooser
    ? () => {
        setEnteredFromChooser(false);
        setCustomFolderMode(false);
        choose("choose");
      }
    : undefined;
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
  const showT3 =
    t3 &&
    (!workspaceRoot || t3ThreadsForFolder(local.data, workspaceRoot, { withOptIn: true }) > 0);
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
        // A T3 Code import stops after its current short batch when the picker unmounts.
        if (!next && (!busy || unavailable || source === "t3")) closeFideImport();
      }}
    >
      <DialogPopup className="max-w-3xl has-[[data-import-workspace]]:max-w-[64rem] max-sm:has-[[data-import-workspace]]:h-[90dvh] sm:h-[min(42rem,calc(100dvh-4rem))] sm:has-[[data-import-summary]]:h-auto sm:has-[[data-import-summary]]:max-w-lg">
        {environment && canImport && source === "agents" ? (
          <Suspense
            fallback={
              <DialogHeader>
                <DialogTitle>Loading agent history…</DialogTitle>
              </DialogHeader>
            }
          >
            <AgentPicker
              request={{ ...request, environmentId }}
              label={environmentLabel}
              machineKind={machineKind}
              busy={busy}
              setBusy={setBusy}
              onBack={onBack}
            />
          </Suspense>
        ) : environment && canImport && source === "t3" && (t3 || allowCustom) ? (
          <FideT3Picker
            environmentId={environmentId}
            label={environmentLabel}
            machineKind={machineKind}
            workspaceRoot={workspaceRoot}
            allowCustomT3Home={allowCustom}
            initialCustomFolder={customFolderMode || !t3}
            defaultAvailable={t3}
            busy={busy}
            setBusy={setBusy}
            close={closeFideImport}
            onBack={onBack}
            onImported={() =>
              appAtomRegistry.refresh(agentSessionScan({ environmentId, input: {} }))
            }
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Import projects and threads</DialogTitle>
              <DialogDescription>
                {unavailable
                  ? "This environment is unavailable or you no longer have permission to import."
                  : canSwitchEnvironment
                    ? "Projects and threads stay on the selected environment."
                    : (workspaceRoot ?? environment?.label)}
              </DialogDescription>
              {canSwitchEnvironment ? (
                <div className="flex items-center gap-2 pt-1">
                  <span className="shrink-0 text-xs text-muted-foreground">Environment</span>
                  <Select
                    value={environmentId}
                    onValueChange={(next) => {
                      if (next !== null) {
                        setEnvironmentId(next);
                        setCustomFolderMode(false);
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-auto max-w-80" aria-label="Environment">
                      <SelectValue>
                        {(value: EnvironmentId) => {
                          const candidate = importableEnvironments.find(
                            (item) => item.environmentId === value,
                          );
                          return candidate ? (
                            <EnvironmentOptionLabel
                              environment={candidate}
                              environments={importableEnvironments}
                            />
                          ) : (
                            (environment?.label ?? null)
                          );
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup alignItemWithTrigger={false}>
                      {importableEnvironments.map((candidate) => (
                        <SelectItem
                          hideIndicator
                          key={candidate.environmentId}
                          value={candidate.environmentId}
                        >
                          <EnvironmentOptionLabel
                            environment={candidate}
                            environments={importableEnvironments}
                          />
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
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
                            setEnteredFromChooser(true);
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
                                setEnteredFromChooser(true);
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
                          <p>No matching threads found.</p>
                          {allowCustom ? (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => {
                                setCustomFolderMode(true);
                                setEnteredFromChooser(true);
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
            <DialogFooter className="mt-auto" variant="bare">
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
