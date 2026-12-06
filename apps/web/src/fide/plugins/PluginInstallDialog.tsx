import { getAddProjectInitialQuery } from "@t3tools/client-runtime/operations/projects";
import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import {
  appendBrowsePathSegment,
  hasTrailingPathSeparator,
} from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentId,
  EnvironmentMachineKind,
  FidePluginSkippedItem,
  FidePluginSource,
  FidePluginsPrepareResult,
  ProjectId,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";
import { FolderIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { getEnvironmentBrowsePlatform } from "~/components/CommandPalette.logic";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { useEnvironments } from "~/state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  discardCommand,
  failureMessage,
  installCommand,
  pluginCommandOptions,
  prepareCommand,
} from "./pluginCommands";
import {
  buildInstallInputs,
  initialInstallDraft,
  mergeInputSpecs,
  pickDeclaredInputs,
  type InputDraftValue,
} from "./pluginInputs";
import { PluginInputsFields } from "./PluginInputsFields";
import { createInstallSession, reviewGroups, type PrepareOutcome } from "./pluginInstallSession";
import { isUnsupportedPluginRpc, unsupportedPluginsText } from "./pluginScope";
import { commitDiffers, looksLikeUrl, shortCommit } from "./pluginSource";
import { PluginSourceLink } from "./PluginSourceLink";

const BROWSE_SUGGESTION_LIMIT = 100;

type Project = { readonly id: ProjectId; readonly title: string };

export interface PluginInstallTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind?: EnvironmentMachineKind | undefined;
  readonly fideServer?: boolean | undefined;
  readonly projects: ReadonlyArray<Project>;
  /** The projects a new install starts on for. */
  readonly defaultProjectIds: ReadonlyArray<ProjectId>;
}

type Fetched = ReadonlyArray<{
  readonly target: PluginInstallTarget;
  readonly outcome: PrepareOutcome;
}>;

/**
 * Three-step plugin install: pick environment(s) when several are eligible, choose a folder or
 * GitHub URL, then review and choose projects. `createInstallSession` installs or discards every
 * fetched checkout.
 */
export function PluginInstallDialog(props: {
  /** The environments it can install on. */
  readonly targets: readonly [PluginInstallTarget, ...PluginInstallTarget[]];
  /** A GitHub URL to start from, to install what another environment already has. */
  readonly initialSource?: string;
  /** What another environment has installed, to point out when this fetch is a different commit. */
  readonly recorded?: { readonly source: FidePluginSource; readonly fromLabel: string };
  /** Environments that now have the plugin, so their lists can reload. */
  readonly onInstalled: (environmentIds: readonly EnvironmentId[]) => void;
  readonly onClose: () => void;
}) {
  const { targets } = props;
  const inputId = useId();
  const { environments } = useEnvironments();
  const canChooseEnvironments = targets.length > 1 && props.initialSource === undefined;
  const [step, setStep] = useState<"environments" | "source">(() =>
    canChooseEnvironments ? "environments" : "source",
  );
  const [chosen, setChosen] = useState<ReadonlySet<EnvironmentId>>(() =>
    canChooseEnvironments ? new Set() : new Set(targets.map((target) => target.environmentId)),
  );
  const chosenTargets = targets.filter((target) => chosen.has(target.environmentId));
  const singleTarget = chosenTargets.length === 1 ? chosenTargets[0] : undefined;
  const browseEnvironmentId = singleTarget?.environmentId ?? targets[0].environmentId;
  const environment = environments.find(
    (candidate) => candidate.environmentId === browseEnvironmentId,
  );
  const access = useFilesystemReadAccess(browseEnvironmentId);
  const initialQueryFor = (environmentId: EnvironmentId) =>
    getAddProjectInitialQuery(
      environments.find((candidate) => candidate.environmentId === environmentId)?.serverConfig
        ?.settings.addProjectBaseDirectory,
    );
  const [query, setQuery] = useState(
    () => props.initialSource ?? (singleTarget ? initialQueryFor(singleTarget.environmentId) : ""),
  );
  const [fetched, setFetched] = useState<Fetched | null>(null);
  const [problems, setProblems] = useState<ReadonlyArray<string>>([]);
  const [picked, setPicked] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [enabledProjects, setEnabledProjects] = useState<
    ReadonlyMap<EnvironmentId, ReadonlyArray<ProjectId>>
  >(new Map());
  const [inputDraft, setInputDraft] = useState<Record<string, InputDraftValue>>({});
  const [showInputErrors, setShowInputErrors] = useState(false);
  const [installed, setInstalled] = useState<ReadonlySet<EnvironmentId>>(new Set());
  // Fetched, but left out of an install that ran, so the checkout is gone.
  const [dismissed, setDismissed] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [installFailures, setInstallFailures] = useState<ReadonlyMap<EnvironmentId, string>>(
    new Map(),
  );
  const [busy, setBusy] = useState<"prepare" | "install" | null>(null);

  const runPrepare = useAtomCommand(prepareCommand, pluginCommandOptions);
  const runInstall = useAtomCommand(installCommand, pluginCommandOptions);
  const runDiscard = useAtomCommand(discardCommand);
  const [session] = useState(() =>
    createInstallSession({
      prepare: async (environmentId, source, signal) => {
        const outcome = await runPrepare({ environmentId, input: { source } }, { signal });
        if (outcome._tag === "Success") return { kind: "prepared", prepared: outcome.value };
        if (isUnsupportedPluginRpc(outcome.cause)) return { kind: "unsupported" };
        return { kind: "failed", message: failureMessage(outcome) };
      },
      install: async (environmentId, input) => {
        const outcome = await runInstall({ environmentId, input });
        if (outcome._tag === "Success") return { kind: "installed" };
        return isUnsupportedPluginRpc(outcome.cause)
          ? { kind: "failed", message: "This environment does not support installing plugins." }
          : { kind: "failed", message: failureMessage(outcome) };
      },
      discard: async (environmentId, staged) => {
        await runDiscard({ environmentId, input: { staged } });
      },
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds fetches and downloaded checkouts on environments until unmount, which must stop the one and delete the other
  useEffect(
    () => () => {
      void session.close();
    },
    [session],
  );

  const trimmed = query.trim();
  const isUrl = looksLikeUrl(trimmed);
  const browsePath = getFilesystemBrowsePath(
    query,
    getEnvironmentBrowsePlatform(environment?.serverConfig?.environment.platform.os),
    access.canReadFiles,
  );
  const browseQuery = useEnvironmentQuery(
    step === "source" &&
      singleTarget !== undefined &&
      !isUrl &&
      fetched === null &&
      browsePath.isBrowsing &&
      browsePath.directoryPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId: singleTarget.environmentId,
          input: { partialPath: browsePath.directoryPath },
        })
      : null,
  );
  const { visibleEntries, exactEntry } = filterFilesystemBrowseEntries(
    browseQuery.data?.entries ?? [],
    browsePath.filterQuery,
  );
  // A listing resolves `~/` and names the folder exactly; without one, only an absolute path is safe.
  const folder =
    singleTarget === undefined
      ? null
      : (exactEntry?.fullPath ??
        (hasTrailingPathSeparator(trimmed) && browseQuery.data
          ? browseQuery.data.parentPath
          : isAbsolutePath(trimmed)
            ? trimmed
            : null));
  const source = isUrl ? trimmed : folder;
  const parentPath = browsePath.canBrowseUp ? browsePath.parentPath : null;
  const hiddenCount = Math.max(0, visibleEntries.length - BROWSE_SUGGESTION_LIMIT);
  const rowClassName =
    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";
  // One that installed it already would only fail as already installed.
  const availableTargets = targets.filter((target) => !installed.has(target.environmentId));
  const allAvailableChosen =
    availableTargets.length > 0 &&
    availableTargets.every((target) => chosen.has(target.environmentId));
  const fetchTargets = chosenTargets.filter((target) => !installed.has(target.environmentId));
  const alreadyInstalled = chosenTargets.filter((target) => installed.has(target.environmentId));
  const labels = fetchTargets.map((target) => target.label).join(", ");
  const startsOn = chosenTargets.flatMap((target) =>
    target.defaultProjectIds.flatMap((id) => {
      const project = target.projects.find((candidate) => candidate.id === id);
      return project === undefined ? [] : [project.title];
    }),
  );
  const toggleChosen = (environmentId: EnvironmentId, on: boolean) =>
    setChosen((current) => {
      const next = new Set(current);
      if (on) next.add(environmentId);
      else next.delete(environmentId);
      return next;
    });
  const proceedToSource = () => {
    if (chosenTargets.length === 0) return;
    setProblems([]);
    if (chosenTargets.length === 1 && chosenTargets[0] !== undefined) {
      if (!looksLikeUrl(query.trim())) {
        setQuery(initialQueryFor(chosenTargets[0].environmentId));
      }
    } else if (!looksLikeUrl(query.trim())) {
      setQuery("");
    }
    setStep("source");
  };

  const prepare = async () => {
    if (source === null || busy !== null || fetchTargets.length === 0) return;
    setBusy("prepare");
    setProblems([]);
    const outcomes = await session.prepare(
      fetchTargets.map((target) => target.environmentId),
      source,
    );
    // Closed while waiting: the session already discarded whatever arrived.
    if (outcomes === null) return;
    setBusy(null);
    const results = outcomes.map(({ environmentId, outcome }) => ({
      target: targetOf(fetchTargets, environmentId),
      outcome,
    }));
    const unready = results.flatMap(({ target, outcome }) =>
      outcome.kind === "prepared" ? [] : [{ target, outcome }],
    );
    if (unready.length === results.length) {
      setProblems(
        unready.map(({ target, outcome }) =>
          fetchTargets.length === 1
            ? problemText(outcome, target)
            : `${target.label}: ${problemText(outcome, target)}`,
        ),
      );
      return;
    }
    setFetched(results);
    setPicked(
      new Set(
        results.flatMap(({ target, outcome }) =>
          outcome.kind === "prepared" ? [target.environmentId] : [],
        ),
      ),
    );
    setEnabledProjects(
      new Map(results.map(({ target }) => [target.environmentId, target.defaultProjectIds])),
    );
    const preparedSpecs = mergeInputSpecs(
      results.flatMap(({ outcome }) =>
        outcome.kind === "prepared" ? [outcome.prepared.definition.inputs] : [],
      ),
    );
    setInputDraft(initialInstallDraft(preparedSpecs));
    setShowInputErrors(false);
    setDismissed(new Set());
    setInstallFailures(new Map());
  };

  const close = () => {
    void session.close();
    props.onClose();
  };

  const back = () => {
    void session.reset();
    setFetched(null);
    setInputDraft({});
    setShowInputErrors(false);
    setProblems([]);
  };

  const ready = (fetched ?? []).flatMap(({ target, outcome }) =>
    outcome.kind === "prepared" ? [{ target, prepared: outcome.prepared }] : [],
  );
  const installable = ready.filter(
    ({ target }) =>
      picked.has(target.environmentId) &&
      !installed.has(target.environmentId) &&
      !dismissed.has(target.environmentId),
  );
  const declaredInputSpecs = mergeInputSpecs(
    installable.map(({ prepared }) => prepared.definition.inputs),
  );
  const hasInputs = Object.keys(declaredInputSpecs).length > 0;
  const builtInputs = buildInstallInputs(declaredInputSpecs, inputDraft);

  const install = async () => {
    if (busy !== null || installable.length === 0) return;
    if (!builtInputs.ok) {
      setShowInputErrors(true);
      return;
    }
    setBusy("install");
    const report = await session.install(
      new Map(
        installable.map(({ target, prepared }) => {
          const inputs = pickDeclaredInputs(prepared.definition.inputs, builtInputs.inputs);
          return [
            target.environmentId,
            {
              enabledProjectIds: enabledProjects.get(target.environmentId) ?? [],
              ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
            },
          ];
        }),
      ),
    );
    setBusy(null);
    if (report.installed.length > 0) props.onInstalled(report.installed);
    if (report.failed.length === 0) {
      props.onClose();
      return;
    }
    // The ones that installed stay installed; the failed ones keep their checkout to retry.
    setInstalled((current) => new Set([...current, ...report.installed]));
    setDismissed((current) => new Set([...current, ...report.discarded]));
    setInstallFailures(new Map(report.failed.map((entry) => [entry.environmentId, entry.message])));
  };

  const toggleProject = (environmentId: EnvironmentId, projectId: ProjectId, on: boolean) =>
    setEnabledProjects((current) => {
      const ids = (current.get(environmentId) ?? []).filter((id) => id !== projectId);
      return new Map(current).set(environmentId, on ? [...ids, projectId] : ids);
    });

  const toggleEnvironment = (environmentId: EnvironmentId, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(environmentId);
      else next.delete(environmentId);
      return next;
    });

  const firstReady = ready[0];
  const groups = reviewGroups(
    ready.map(({ target, prepared }) => ({ environmentId: target.environmentId, prepared })),
  );
  const several = (fetched?.length ?? 0) > 1;
  const labelOf = (environmentId: EnvironmentId) => targetOf(targets, environmentId).label;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && busy !== "install") close();
      }}
    >
      <DialogPopup>
        {fetched === null || firstReady === undefined ? (
          step === "environments" ? (
            <form
              className="flex min-h-0 flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                proceedToSource();
              }}
            >
              <DialogHeader>
                <DialogTitle>Install a plugin</DialogTitle>
                <DialogDescription>
                  Choose which environments to install the plugin on. GitHub plugins can install on
                  several at once; a local folder installs on one.
                </DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between pb-1 text-xs text-muted-foreground">
                    <span>
                      {chosenTargets.length === 0
                        ? "Select one or more environments"
                        : `${chosenTargets.length} selected`}
                    </span>
                    {availableTargets.length > 0 ? (
                      <button
                        type="button"
                        className="cursor-pointer text-foreground underline-offset-2 hover:underline"
                        onClick={() =>
                          setChosen(
                            allAvailableChosen
                              ? new Set()
                              : new Set(availableTargets.map((target) => target.environmentId)),
                          )
                        }
                      >
                        {allAvailableChosen ? "Clear" : "Select all"}
                      </button>
                    ) : null}
                  </div>
                  {targets.map((target) => {
                    const done = installed.has(target.environmentId);
                    const projectCount =
                      target.projects.length === 0
                        ? "No projects yet"
                        : `${target.projects.length} ${target.projects.length === 1 ? "project" : "projects"}`;
                    return (
                      <label
                        key={target.environmentId}
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2 text-sm hover:bg-muted/50"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Checkbox
                            checked={done || chosen.has(target.environmentId)}
                            disabled={done}
                            onCheckedChange={(checked) =>
                              toggleChosen(target.environmentId, checked === true)
                            }
                          />
                          {target.machineKind ? (
                            <EnvironmentMachineIcon
                              aria-hidden
                              kind={target.machineKind}
                              className="size-4 shrink-0 text-muted-foreground"
                            />
                          ) : null}
                          <span className="truncate font-medium text-foreground">
                            {target.label}
                          </span>
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {done ? "Installed" : projectCount}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </DialogPanel>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>
                  Cancel
                </Button>
                <Button type="submit" disabled={fetchTargets.length === 0}>
                  Next
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <form
              className="flex min-h-0 flex-col"
              aria-busy={busy === "prepare"}
              onSubmit={(event) => {
                event.preventDefault();
                void prepare();
              }}
            >
              <DialogHeader>
                <DialogTitle>Install a plugin</DialogTitle>
                <DialogDescription>
                  {singleTarget !== undefined ? (
                    <>
                      Paste the URL of a plugin folder on GitHub, or choose a plugin folder on{" "}
                      <span className="font-medium text-foreground">{singleTarget.label}</span>.
                      Next, you review what it adds and pick the projects it is on for.
                    </>
                  ) : (
                    <>
                      Paste the URL of a plugin folder on GitHub to install on{" "}
                      <span className="font-medium text-foreground">
                        {chosenTargets.map((target) => target.label).join(", ")}
                      </span>
                      .
                      {canChooseEnvironments
                        ? " To install from a local folder, go back and choose one environment."
                        : ""}
                    </>
                  )}
                </DialogDescription>
                <div className="flex flex-col gap-2 pt-1">
                  <Label htmlFor={inputId}>
                    {singleTarget !== undefined ? "Folder path or GitHub URL" : "GitHub URL"}
                  </Label>
                  <Input
                    id={inputId}
                    font="mono"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      singleTarget !== undefined
                        ? "/path/to/plugin or https://github.com/owner/repo/tree/main/plugins/name"
                        : "https://github.com/owner/repo/tree/main/plugins/name"
                    }
                    value={query}
                    disabled={busy === "prepare"}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    autoFocus
                  />
                </div>
              </DialogHeader>
              <DialogPanel>
                {startsOn.length > 0 ? (
                  <p className="pb-2 text-muted-foreground text-xs">
                    It starts on for {[...new Set(startsOn)].join(", ")}; you can change that in the
                    review.
                  </p>
                ) : null}
                {singleTarget === undefined || isUrl ? (
                  <div className="min-h-40 space-y-2 text-muted-foreground text-sm">
                    {fetchTargets.length > 0 ? (
                      <p>
                        {fetchTargets.length === 1 ? labels : `Each of ${labels}`} fetches only that
                        folder, using its own GitHub sign-in when it has one, and shows you what the
                        plugin does before anything is installed.
                      </p>
                    ) : null}
                    {alreadyInstalled.length > 0 ? (
                      <p>
                        Already installed on{" "}
                        {alreadyInstalled.map((target) => target.label).join(", ")}.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div className="-mx-2 flex min-h-40 flex-col">
                    {parentPath !== null ? (
                      <button
                        type="button"
                        className={rowClassName}
                        onClick={() => setQuery(parentPath)}
                      >
                        <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                        ..
                      </button>
                    ) : null}
                    {visibleEntries.slice(0, BROWSE_SUGGESTION_LIMIT).map((entry) => (
                      <button
                        key={entry.fullPath}
                        type="button"
                        className={rowClassName}
                        onClick={() =>
                          setQuery(appendBrowsePathSegment(browsePath.directoryPath, entry.name))
                        }
                      >
                        <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 truncate">{entry.name}</span>
                      </button>
                    ))}
                    {browseQuery.error ? (
                      <p role="alert" className="px-2 py-1.5 text-sm text-muted-foreground">
                        {browseQuery.error}
                      </p>
                    ) : browseQuery.isPending && browseQuery.data === null ? (
                      <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
                        Loading folders…
                      </p>
                    ) : hiddenCount > 0 ? (
                      <p className="px-2 py-1.5 text-xs text-muted-foreground">
                        {hiddenCount} more. Keep typing to narrow the list.
                      </p>
                    ) : !access.canReadFiles ? (
                      <p className="px-2 py-1.5 text-sm text-muted-foreground">
                        This connection cannot browse folders. Enter an absolute path.
                      </p>
                    ) : null}
                  </div>
                )}
                {busy === "prepare" ? (
                  <p
                    role="status"
                    className="flex items-center gap-2 pt-2 text-muted-foreground text-xs"
                  >
                    <Spinner size="xs" />
                    {isUrl ? "Fetching the plugin from GitHub…" : "Reading the plugin…"}
                  </p>
                ) : null}
                {problems.length > 0 ? (
                  <div role="alert" className="space-y-0.5 pt-2 text-destructive text-xs">
                    {problems.map((problem) => (
                      <p key={problem}>{problem}</p>
                    ))}
                  </div>
                ) : null}
              </DialogPanel>
              <DialogFooter>
                {canChooseEnvironments ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => {
                      setProblems([]);
                      setStep("environments");
                    }}
                  >
                    Back
                  </Button>
                ) : null}
                <Button type="button" variant="outline" onClick={close}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={source === null || busy !== null || fetchTargets.length === 0}
                >
                  Next
                </Button>
              </DialogFooter>
            </form>
          )
        ) : (
          <form
            className="flex min-h-0 flex-col"
            aria-busy={busy === "install"}
            onSubmit={(event) => {
              event.preventDefault();
              void install();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                Install {firstReady.prepared.name}
                {firstReady.prepared.definition.version ? (
                  <span className="ms-1.5 font-normal text-muted-foreground text-sm">
                    {firstReady.prepared.definition.version}
                  </span>
                ) : null}
              </DialogTitle>
              <DialogDescription>
                Review what this plugin adds on{" "}
                {several ? "each environment" : firstReady.target.label}. Nothing is installed until
                you choose Install.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-4">
                {new Set(
                  groups
                    .map((group) => group.prepared.digest)
                    .filter((digest): digest is string => digest !== undefined),
                ).size > 1 ? (
                  <p role="alert" className="text-warning text-xs">
                    Environments fetched different plugin contents (digests differ). Review each
                    group before installing.
                  </p>
                ) : null}
                {groups.map((group) => (
                  <div key={group.environmentIds.join()} className="flex flex-col gap-2">
                    {groups.length > 1 ? (
                      <p className="font-medium text-foreground text-xs">
                        On {group.environmentIds.map(labelOf).join(", ")}
                      </p>
                    ) : null}
                    <PluginReview prepared={group.prepared} />
                  </div>
                ))}

                {hasInputs ? (
                  <section className="space-y-2 border-border/70 border-t pt-3">
                    <h3 className="font-medium text-foreground text-xs">Configuration</h3>
                    <PluginInputsFields
                      specs={declaredInputSpecs}
                      draft={inputDraft}
                      errors={showInputErrors && !builtInputs.ok ? builtInputs.errors : {}}
                      disabled={busy === "install"}
                      mode="install"
                      onChange={(key, value) =>
                        setInputDraft((current) => ({ ...current, [key]: value }))
                      }
                    />
                  </section>
                ) : null}

                {fetched.map(({ target, outcome }) => {
                  const environmentId = target.environmentId;
                  const done = installed.has(environmentId);
                  const left = dismissed.has(environmentId);
                  const fetchedSource =
                    outcome.kind === "prepared" ? outcome.prepared.source : undefined;
                  const failure = installFailures.get(environmentId);
                  const projects = (
                    <ProjectChoices
                      environmentLabel={target.label}
                      projects={target.projects}
                      enabledProjectIds={enabledProjects.get(environmentId) ?? []}
                      disabled={busy === "install"}
                      onToggle={(projectId, on) => toggleProject(environmentId, projectId, on)}
                    />
                  );
                  if (outcome.kind !== "prepared") {
                    return (
                      <p key={environmentId} className="text-destructive text-xs">
                        {target.label}: {problemText(outcome, target)}
                      </p>
                    );
                  }
                  const note =
                    props.recorded !== undefined &&
                    fetchedSource !== undefined &&
                    commitDiffers(props.recorded.source, fetchedSource) ? (
                      <p className="text-warning text-xs">
                        This is commit {shortCommit(fetchedSource)}, not{" "}
                        {shortCommit(props.recorded.source)} as installed on{" "}
                        {props.recorded.fromLabel}.
                      </p>
                    ) : null;
                  if (!several) {
                    return (
                      <div key={environmentId} className="flex flex-col gap-3">
                        {note}
                        {projects}
                      </div>
                    );
                  }
                  return (
                    <section
                      key={environmentId}
                      className="flex flex-col gap-2 border-border/70 border-t pt-3"
                    >
                      <label className="flex items-center gap-2 text-foreground text-xs">
                        <Checkbox
                          checked={done || (picked.has(environmentId) && !left)}
                          disabled={done || left || busy === "install"}
                          onCheckedChange={(checked) =>
                            toggleEnvironment(environmentId, checked === true)
                          }
                        />
                        <span className="min-w-0 truncate font-medium">{target.label}</span>
                        <span className="text-muted-foreground">
                          {done
                            ? "Installed"
                            : left
                              ? "Not installed"
                              : fetchedSource !== undefined
                                ? `Ready at commit ${shortCommit(fetchedSource)}`
                                : "Ready"}
                        </span>
                      </label>
                      {note}
                      {failure !== undefined ? (
                        <p role="alert" className="text-destructive text-xs">
                          Could not install on {target.label}: {failure}
                        </p>
                      ) : null}
                      {!done && !left && picked.has(environmentId) ? projects : null}
                    </section>
                  );
                })}
              </div>
              {fetched.length === 1 && installFailures.size > 0 ? (
                <p role="alert" className="pt-2 text-destructive text-xs">
                  {[...installFailures.values()][0]}
                </p>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy !== null} onClick={back}>
                Back
              </Button>
              <Button type="button" variant="outline" disabled={busy !== null} onClick={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={busy !== null || installable.length === 0 || !builtInputs.ok}
              >
                {busy === "install" ? "Installing…" : "Install"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}

const problemText = (
  outcome: Exclude<PrepareOutcome, { kind: "prepared" }>,
  target: PluginInstallTarget,
) => (outcome.kind === "failed" ? outcome.message : unsupportedPluginsText(target));

const targetOf = (targets: ReadonlyArray<PluginInstallTarget>, environmentId: string) => {
  const target = targets.find((candidate) => candidate.environmentId === environmentId);
  if (target === undefined) throw new Error(`${environmentId} is not an install target here.`);
  return target;
};

function ProjectChoices(props: {
  readonly environmentLabel: string;
  readonly projects: ReadonlyArray<Project>;
  readonly enabledProjectIds: ReadonlyArray<ProjectId>;
  readonly disabled: boolean;
  readonly onToggle: (projectId: ProjectId, enabled: boolean) => void;
}) {
  return (
    <section className="space-y-1.5 text-muted-foreground text-xs">
      <h3 className="font-medium text-foreground text-xs">
        Turn on for projects on {props.environmentLabel}
      </h3>
      {props.projects.length === 0 ? (
        <p>{props.environmentLabel} has no projects yet. You can turn the plugin on later.</p>
      ) : (
        props.projects.map((project) => (
          <label key={project.id} className="flex items-center gap-2 text-foreground">
            <Checkbox
              checked={props.enabledProjectIds.includes(project.id)}
              disabled={props.disabled}
              onCheckedChange={(checked) => props.onToggle(project.id, checked === true)}
            />
            <span className="min-w-0 truncate">{project.title}</span>
          </label>
        ))
      )}
    </section>
  );
}

function PluginReview({ prepared }: { readonly prepared: FidePluginsPrepareResult }) {
  const { definition } = prepared;
  const headingClassName = "font-medium text-foreground text-xs";
  const skipped = definition.skipped ?? [];
  const skippedByKind: ReadonlyArray<{
    readonly kind: FidePluginSkippedItem["kind"];
    readonly label: string;
    readonly items: ReadonlyArray<FidePluginSkippedItem>;
  }> = (
    [
      {
        kind: "mcp-server" as const,
        label: "MCP servers",
        items: skipped.filter((item) => item.kind === "mcp-server"),
      },
      {
        kind: "skill" as const,
        label: "Skills",
        items: skipped.filter((item) => item.kind === "skill"),
      },
      {
        kind: "unsupported-component" as const,
        label: "Unsupported",
        items: skipped.filter((item) => item.kind === "unsupported-component"),
      },
    ] satisfies ReadonlyArray<{
      readonly kind: FidePluginSkippedItem["kind"];
      readonly label: string;
      readonly items: ReadonlyArray<FidePluginSkippedItem>;
    }>
  ).filter((group) => group.items.length > 0);
  const skippedReasons = new Set(skipped.map((item) => item.reason));
  const advisoryWarnings = definition.warnings.filter(
    (warning) => ![...skippedReasons].some((reason) => warning.includes(reason)),
  );

  return (
    <div className="flex flex-col gap-3 text-muted-foreground text-xs">
      {definition.executionTier !== undefined ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            size="sm"
            variant={definition.executionTier === "local-code" ? "warning" : "outline"}
          >
            {definition.executionTier === "local-code" ? "Runs local code" : "No local code"}
          </Badge>
          <span>
            {definition.executionTier === "local-code"
              ? "Runs local commands or scripts on this environment."
              : "Skills and remote MCP servers only; no local commands or scripts."}
          </span>
        </div>
      ) : null}

      {definition.description ? <p>{definition.description}</p> : null}

      <section className="space-y-1">
        <h3 className={headingClassName}>Source</h3>
        {prepared.source !== undefined ? (
          <PluginSourceLink source={prepared.source} />
        ) : "root" in prepared.install ? (
          <p className="break-all font-mono text-2xs">{prepared.install.root}</p>
        ) : null}
      </section>

      <section className="space-y-1">
        <h3 className={headingClassName}>Skills</h3>
        {definition.skills.length === 0 ? (
          <p>None.</p>
        ) : (
          <ul className="space-y-0.5">
            {definition.skills.map((skill) => (
              <li key={skill.name}>
                <span className="font-mono text-foreground">
                  /{prepared.name}:{skill.name}
                </span>{" "}
                {skill.description}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-1">
        <h3 className={headingClassName}>MCP servers</h3>
        {definition.mcpServers.length === 0 ? (
          <p>None.</p>
        ) : (
          <ul className="space-y-1.5">
            {definition.mcpServers.map((server) => (
              <li key={server.name}>
                <span className="text-foreground">{server.name}</span>{" "}
                <span>
                  ({server.transport === "stdio" ? "runs on this environment" : "remote"})
                </span>
                {server.runs === undefined ? (
                  <p>This environment did not report what it runs.</p>
                ) : (
                  <p className="break-all font-mono text-2xs">{server.runs}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {skippedByKind.length > 0 ? (
        <section className="space-y-1.5 text-warning">
          <h3 className="font-medium text-xs">Skipped</h3>
          {skippedByKind.map((group) => (
            <div key={group.kind} className="space-y-0.5">
              <p className="font-medium text-2xs">{group.label}</p>
              <ul className="space-y-0.5">
                {group.items.map((item) => (
                  <li key={`${item.kind}:${item.name}:${item.reason}`}>
                    <span className="font-mono">{item.name}</span>: {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}

      {advisoryWarnings.length > 0 ? (
        <section className="space-y-0.5 text-warning">
          {advisoryWarnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </section>
      ) : null}
    </div>
  );
}
