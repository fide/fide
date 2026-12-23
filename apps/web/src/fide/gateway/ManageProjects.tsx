import { useToolsFilter } from "../ToolsFilters";
import {
  AuthSettingsWriteScope,
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { FolderIcon } from "lucide-react";
import { useEffect, useState, useRef, useImperativeHandle, type Ref } from "react";
import { EnvironmentScopeMenu } from "~/components/settings/SettingsScopeSentence";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { foldSearchText } from "@t3tools/shared/path";
import {
  countProjectDisplayNames,
  settingsScopeEnvironmentLabel,
} from "~/components/settings/settingsScopeAxis";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { useEnvironments } from "~/state/environments";
import { Input } from "~/components/ui/input";
import { Checkbox } from "~/components/ui/checkbox";
import { Button } from "~/components/ui/button";

import { serverEnvironment } from "~/state/server";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironmentsWithScope } from "~/state/session";
import type { FideWorkspace } from "../workspaceApi";
import {
  removalGrantIds,
  filterProjectRows,
  inspectAssignment,
  setVisibleProjects,
  saveAssignments,
  connectionServerName,
  sameAssignment,
  type Assignment as Selection,
} from "./manageProjects.logic";
import {
  selectionDraft,
  useEnvironmentAssignment,
  type AssignmentDraft,
} from "./useEnvironmentAssignment";
import { toastManager } from "~/components/ui/toast";
import type { GatewayConnectedClient, GatewayMcpConnection } from "./gatewaySchemas";

type ProjectProps = {
  workspace: FideWorkspace;
  connection: GatewayMcpConnection | "full";
  busy: boolean;
  url: string;
};
type SectionHandle = { save: (signal: AbortSignal) => Promise<void> };

export function useProjectChanges(full: boolean) {
  const [machine, setMachine] = useToolsFilter("projectEnvironment", undefined);
  const [filter, setFilter] = useToolsFilter("projectSearch", "");
  const [drafts, setDrafts] = useState<ReadonlyMap<EnvironmentId, AssignmentDraft>>(new Map());
  const active = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop waiting for the environment and cancel retries when the connection editor closes
  useEffect(() => () => active.current?.abort(), []);
  const sections = useRef(new Map<EnvironmentId, SectionHandle>());
  const update = (id: EnvironmentId, draft: AssignmentDraft | null) =>
    setDrafts((prev) => {
      const next = new Map(prev);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
  const pending = [...drafts.keys()];
  const unconfirmed =
    full && [...drafts.values()].some((d) => d.selection === "all" && !d.confirmed);
  async function submit() {
    const controller = new AbortController();
    active.current = controller;
    const failed = await saveAssignments(pending, async (id) => {
      const section = sections.current.get(id);
      if (!section) throw new Error("This environment is unavailable. Reconnect before retrying.");
      await section.save(controller.signal);
    });
    if (controller.signal.aborted) return false;
    active.current = null;
    setDrafts((prev) => {
      const next = new Map(prev);
      for (const id of pending) {
        const draft = next.get(id);
        if (draft && failed.has(id))
          next.set(id, { ...draft, recovering: false, error: failed.get(id)! });
        else next.delete(id);
      }
      return next;
    });

    toastManager.add(
      failed.size
        ? {
            type: "error",
            title:
              failed.size === 1
                ? "One environment needs attention."
                : `${failed.size} environments need attention.`,
          }
        : {
            type: "success",
            title: "Projects updated",
            timeout: 0,
            data: { dismissAfterVisibleMs: 2000 },
          },
    );
    return failed.size === 0;
  }
  const register = (id: EnvironmentId, handle: SectionHandle | null) => {
    if (handle) sections.current.set(id, handle);
    else sections.current.delete(id);
  };
  const recovering = [...drafts.values()].some((d) => d.recovering);
  const retry = pending.length > 0 && [...drafts.values()].every((d) => d.saved && d.error);
  return {
    machine,
    setMachine,
    filter,
    setFilter,
    drafts,
    hasUnsaved: [...drafts.values()].some((draft) => !draft.saved),
    discard: () => setDrafts((prev) => new Map([...prev].filter(([, draft]) => draft.saved))),
    register,
    update,
    pending,
    unconfirmed,
    submit,
    recovering,
    retry,
    retryRemoval: retry && [...drafts.values()].some((d) => d.grantIds?.length),
  };
}

const signInPermissions = environmentAtomList("fide-project-sign-in", (id) =>
  serverEnvironment.mcpGatewaySignInStart.permissionAtom(id),
);

export function ManageProjects({
  changes,
  clients,
  ...props
}: ProjectProps & {
  changes: ReturnType<typeof useProjectChanges>;
  clients: readonly GatewayConnectedClient[];
}) {
  const { environments } = useEnvironments();
  const { filter, drafts, register, pending } = changes;
  const tableRef = useRef<HTMLDivElement>(null);
  function update(id: EnvironmentId, next: AssignmentDraft | null) {
    if (next && !next.saved && next.selection.length === 0) {
      const grantIds = removalGrantIds(
        clients,
        id,
        props.connection === "full" ? null : props.connection.id,
      );
      changes.update(id, { ...next, grantIds });
    } else {
      changes.update(id, next);
    }
  }
  const name = connectionServerName(
    props.workspace.publicId,
    props.connection === "full" ? null : props.connection.id,
  );

  const { groups } = useSettingsScope();
  const machine = environments.some((env) => env.environmentId === changes.machine)
    ? changes.machine
    : undefined;
  const query = foldSearchText(filter.trim());
  const counts = countProjectDisplayNames(groups);
  const writable = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const signInAllowed = useAtomValue(
    signInPermissions(environmentIdsKey(environments.map((env) => env.environmentId))),
  );
  const targets = environments.map((env, index) => {
    const id = env.environmentId;
    const config = env.connection.phase === "connected" ? env.serverConfig : null;
    const current = config ? inspectAssignment(config.settings, name, props.url) : null;
    const draft = drafts.get(id);
    const selection = draft?.selection ?? current;
    return {
      env,
      id,
      config,
      current,
      draft,
      selection,
      editable:
        !props.busy &&
        !draft?.saved &&
        current !== null &&
        current !== "disabled" &&
        config?.environment.capabilities.projectSettingsOverrides === true &&
        writable.has(id) &&
        signInAllowed[index] === true,
      label: settingsScopeEnvironmentLabel(env, environments),
      icon: (
        <EnvironmentMachineIcon
          aria-hidden
          kind={resolveEnvironmentMachineKind(env.serverConfig)}
          className="size-3.5 shrink-0"
        />
      ),
      ids: new Set<ProjectId>(),
    };
  });
  const byId = new Map(targets.map((target) => [target.id, target]));
  const rows = groups.flatMap((group) =>
    group.memberProjects.flatMap((member) => {
      const target = byId.get(member.environmentId);
      if (!target || !target.selection || target.selection === "disabled") return [];
      target.ids.add(member.id);
      const ambiguous =
        (counts.get(group.displayName) ?? 0) > 1 ||
        group.memberProjects.some(
          (other) => other.environmentId === member.environmentId && other.id !== member.id,
        );
      const secondary = [member.archivedAt ? "Archived" : "", ambiguous ? member.workspaceRoot : ""]
        .filter(Boolean)
        .join(" · ");
      return [
        {
          target,
          id: member.id,
          groupKey: group.projectKey,
          label: group.displayName,
          path: member.workspaceRoot,
          secondary,
          icon: (
            <ProjectFavicon
              project={member}
              className="size-4 shrink-0"
              defer={groups.length > 6}
            />
          ),
        },
      ];
    }),
  );
  for (const target of targets) {
    const { selection } = target;
    if (!selection || selection === "disabled" || selection === "all") continue;
    const before = target.draft?.before;
    const ids = before && before !== "all" ? [...before, ...selection] : selection;
    for (const id of ids)
      if (!target.ids.has(id)) {
        target.ids.add(id);
        rows.push({
          target,
          id,
          groupKey: JSON.stringify([target.id, id]),
          label: id,
          path: "",
          secondary: "",
          icon: <FolderIcon className="size-4 shrink-0" aria-hidden />,
        });
      }
  }
  const sections = filterProjectRows(
    rows.map((row) => ({
      ...row,
      environmentId: row.target.id,
      selected:
        row.target.selection === "all" ||
        (row.target.selection !== "disabled" && row.target.selection?.includes(row.id) === true),
      matches: foldSearchText(row.label + " " + row.path).includes(query),
    })),
    machine,
  );
  function changeSelection(changed: typeof sections.visible, checked: boolean) {
    const byEnvironment = new Map<(typeof targets)[number], ProjectId[]>();
    for (const { target, id } of changed) {
      const ids = byEnvironment.get(target);
      if (ids) ids.push(id);
      else byEnvironment.set(target, [id]);
    }
    for (const [target, ids] of byEnvironment) {
      const before = target.draft?.before ?? target.current;
      const selection = target.selection;
      if (
        !target.editable ||
        !before ||
        before === "disabled" ||
        !selection ||
        selection === "disabled"
      )
        continue;
      const next = setVisibleProjects(selection, ids, target.ids, checked);
      if (!sameAssignment(selection, next)) update(target.id, selectionDraft(before, next));
    }
  }

  function projectHeader(items: typeof sections.visible, heading?: string) {
    const editable = items.filter((item) => item.target.editable);
    const checkedCount = editable.filter((item) => item.selected).length;
    const allChecked = editable.length > 0 && checkedCount === editable.length;

    const selectAll = (
      <Checkbox
        aria-label={heading ? `Select all projects in ${heading}` : "Select all visible projects"}
        disabled={!editable.length}
        checked={allChecked}
        indeterminate={checkedCount > 0 && !allChecked}
        onCheckedChange={() => changeSelection(editable, !allChecked)}
      />
    );
    if (heading)
      return (
        <label className="sticky top-0 z-10 flex items-center gap-3 border-y bg-background px-3 py-2 text-xs text-muted-foreground has-enabled:cursor-pointer">
          {selectAll}
          {heading} · {items.length}
        </label>
      );
    return (
      <div className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_40%] items-center gap-3 overflow-hidden border-b px-3 py-2 [scrollbar-gutter:stable]">
        {selectAll}
        <Input
          type="search"
          size="sm"
          placeholder="Search projects…"
          aria-label="Search projects"
          value={filter}
          onChange={(event) => {
            changes.setFilter(event.target.value);
            tableRef.current?.scrollTo(0, 0);
          }}
        />

        <div className="flex min-w-0">
          <EnvironmentScopeMenu
            groups={groups}
            environments={environments}
            singleEnvironment={false}
            value={machine ? { machine } : {}}
            onChange={(next) => {
              changes.setMachine(
                environments.find((env) => env.environmentId === next.machine)?.environmentId,
              );
              tableRef.current?.scrollTo(0, 0);
            }}
          />
        </div>
      </div>
    );
  }

  function projectRows(items: typeof sections.visible, heading?: string) {
    if (!items.length && heading) return null;
    return (
      <section>
        {heading && projectHeader(items, heading)}
        <div className="divide-y divide-border/60">
          {!items.length && (
            <p className="p-3 text-sm text-muted-foreground">
              {query ? "No matching projects" : "No available projects"}
            </p>
          )}
          {items.map((item, index) => {
            const { target, id, label, icon, secondary, selected, groupKey } = item;
            const continued = groupKey === items[index - 1]?.groupKey;
            return (
              <label
                key={JSON.stringify([target.id, id])}
                className="grid grid-cols-[auto_minmax(0,1fr)_40%] items-center gap-3 px-3 py-2.5 hover:bg-accent/50 has-enabled:cursor-pointer"
              >
                <Checkbox
                  checked={selected}
                  disabled={!target.editable}
                  onCheckedChange={(checked) => changeSelection([item], checked)}
                />
                <span className="flex min-w-0 items-center gap-2">
                  {continued ? <span className="size-4 shrink-0" /> : icon}
                  <span className="min-w-0">
                    <span className={continued ? "sr-only" : "block truncate font-medium"}>
                      {label}
                    </span>
                    {secondary && (
                      <span className="block break-all text-xs text-muted-foreground">
                        {secondary}
                      </span>
                    )}
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  {target.icon}
                  <span className="truncate">{target.label}</span>
                </span>
              </label>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <>
      <div className="max-h-[45%] shrink-0 space-y-2 overflow-y-auto overscroll-contain text-sm empty:hidden">
        {targets.map(({ env, id, draft, config, current, label, ids }) => {
          const inScope = !machine || machine === id;
          if (!config || current === null || current === "disabled") {
            const status =
              current === "disabled"
                ? "Off · Enable under MCP servers"
                : config
                  ? "Custom settings · Manage under MCP servers"
                  : env.connection.phase === "connecting"
                    ? "Connecting…"
                    : env.connection.phase === "connected"
                      ? "Settings unavailable"
                      : "Offline";
            return machine === id || draft || (inScope && config) ? (
              <div key={id} className="flex w-full items-center gap-2 text-xs">
                <span>
                  {label} · {status}
                </span>
                {draft && (
                  <>
                    <span role="status">{draft.error ?? "Unsaved changes"}</span>
                    <Button
                      disabled={props.busy}
                      size="sm"
                      variant="ghost"
                      onClick={() => update(id, null)}
                    >
                      {draft.saved ? "Dismiss" : "Discard changes"}
                    </Button>
                  </>
                )}
              </div>
            ) : null;
          }
          return (
            <EnvironmentProjects
              key={id}
              {...props}
              environmentId={id}
              label={label}
              inScope={inScope}
              ids={ids}
              name={name}
              current={current}
              settings={config.settings}
              projectOverrides={config.environment.capabilities.projectSettingsOverrides === true}
              draft={draft}
              update={(next) => update(id, next)}
              ref={(handle) => register(id, handle)}
            />
          );
        })}
        {pending
          .filter((id) => !environments.some((env) => env.environmentId === id))
          .map((id) => (
            <div key={id} className="order-last w-full">
              Environment removed.{" "}
              <Button disabled={props.busy} onClick={() => update(id, null)}>
                {drafts.get(id)?.saved ? "Dismiss" : "Discard changes"}
              </Button>
            </div>
          ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border text-sm">
        {projectHeader(sections.visible)}
        <div
          ref={tableRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
        >
          {projectRows(sections.visible)}
          {projectRows(sections.outsideSearch, "Selected outside search")}
          {projectRows(sections.otherEnvironments, "Selected in other environments")}
        </div>
      </div>
    </>
  );
}

function EnvironmentProjects({
  busy,
  workspace,
  connection,
  environmentId,
  current,
  name,
  settings,
  projectOverrides,
  url,
  label,
  inScope,
  ids,
  draft,
  update,
  ref,
}: ProjectProps & {
  name: string;
  environmentId: EnvironmentId;
  current: Selection;
  settings: ServerSettings;
  projectOverrides: boolean;
  label: string;
  inScope: boolean;
  ids: ReadonlySet<ProjectId>;
  draft: AssignmentDraft | undefined;
  update: (value: AssignmentDraft | null) => void;
  ref: Ref<SectionHandle>;
}) {
  const { resolve, assign, canSignIn, canWrite, signIn, stateLabel } = useEnvironmentAssignment({
    workspace,
    connection,
    environmentId,
    label,
    name,
    url,
    settings,
    projectOverrides,
    current,
    before: draft?.before ?? current,
  });
  const {
    before,
    selection,
    hasAssignment,
    saved,
    all,
    removing,
    gatewayOff,
    changed,
    blocked,
    confirmAll,
  } = resolve(draft, busy);
  useImperativeHandle(ref, () => ({
    save: async (signal) => {
      if (!draft) throw new Error("No pending changes.");
      await assign(draft, { update, signal, busy });
    },
  }));
  const error = draft?.error;
  const needsAttention = hasAssignment && stateLabel !== "Signed in" && stateLabel !== "Checking…";
  const narrowing = before === "all" && !all && !removing;
  const showControls = draft
    ? error || blocked || gatewayOff || !changed || narrowing || saved
    : all || (inScope && (needsAttention || !projectOverrides || blocked));
  if (!showControls || (busy && saved)) return null;
  return (
    <section className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{label}</span>
        {all && <span>Applies to all current and future projects.</span>}
        {narrowing && <span>Future projects won’t get access automatically.</span>}
        {draft && !changed && !saved && !busy && !error && !gatewayOff && (
          <span>Save to reconnect.</span>
        )}
        {!draft && needsAttention && <span>{stateLabel}</span>}
        {all && !draft && (
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canSignIn || !canWrite}
            onClick={() => update(selectionDraft(before, projectOverrides ? [...ids] : []))}
          >
            {projectOverrides && ids.size ? "Limit to current projects" : "Remove access"}
          </Button>
        )}
        {!draft && hasAssignment && (gatewayOff || signIn === "signed-out") && (
          <Button
            disabled={busy || !!blocked}
            variant="outline"
            size="sm"
            onClick={() => update({ before, selection, confirmed: false, saved: false })}
          >
            {gatewayOff ? "Enable gateway" : "Reconnect"}
          </Button>
        )}
      </div>
      {!projectOverrides && <p>This environment doesn’t support per-project access.</p>}
      {confirmAll && draft && (
        <label className="flex cursor-pointer items-start gap-2 rounded-lg border p-3">
          <Checkbox
            checked={draft.confirmed}
            disabled={busy || saved}
            onCheckedChange={(confirmed) => update({ ...draft, confirmed })}
          />
          Give Full access to every current and future project on {label}.
        </label>
      )}
      {draft && gatewayOff && (
        <p>Saving also turns on T3’s MCP gateway for all projects on {label}.</p>
      )}
      {!busy && blocked && <p role="status">{blocked}</p>}
      {!busy && error && error !== blocked && (
        <p role="alert" className="text-destructive">
          {saved && (removing ? "Projects removed. " : "Settings saved. ")}
          {error}
        </p>
      )}
      {draft && !busy && (saved || error || blocked) && (
        <Button size="xs" variant="ghost-muted" onClick={() => update(null)}>
          {saved ? "Dismiss" : "Discard changes"}
        </Button>
      )}
    </section>
  );
}
