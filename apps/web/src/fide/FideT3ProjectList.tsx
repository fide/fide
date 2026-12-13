import { FideT3ThreadFilters, scrollToImportProject, useThreadFilter } from "./FideT3ThreadFilters";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type FideT3ImportContentOptions,
  type FideT3ImportListThreadsInput,
  type FideT3ImportSourceInput,
  type FideT3ImportThreadItem,
  type ProjectId,
  WS_METHODS,
} from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { useDebouncedValue } from "~/state/queries";
import { connectionAtomRuntime } from "~/connection/runtime";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import {
  ALL_THREADS,
  isThreadSelected,
  NO_THREADS,
  plural,
  onlyMatchingThreads,
  projectStatusBadges,
  selectedThreadCount,
  THREAD_STATUS_LABELS,
  threadOptionsInput,
  threadSelectionFor,
  threadSelectionState,
  toggleThread,
  withProjectSelection,
  type ProjectSelections,
  type T3ImportProject,
  skippedSummary,
  importCounts,
  type T3ImportStatusLabel,
  type T3ImportThreadOptions,
  type ThreadSelection,
} from "./t3ImportState";

const listThreads = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:t3-import:list-threads",
  tag: WS_METHODS.fideT3ImportListThreads,
  idleTtlMs: 0,
});

const THREAD_PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 250;
const RELATIVE_DATE_LIMIT_MS = 30 * 24 * 60 * 60 * 1000;

const STATUS_VARIANTS = {
  New: "success",
  "Check updates": "info",
  "Check history": "warning",
  "Deleted in Fide": "outline",
  "Continued in Fide": "secondary",
} as const satisfies Record<T3ImportStatusLabel, string>;

const STATUS_HINTS: Record<T3ImportStatusLabel, string> = {
  New: "Not in Fide yet",
  "Check updates":
    "Changed since your last import. Fide compares it with your copy and adds what's new",
  "Check history":
    "Imported before attachments, plans and tool activity were copied. Fide compares it with your copy and restores anything missing",
  "Deleted in Fide": "You deleted this thread in Fide after importing it. Importing brings it back",
  "Continued in Fide":
    "You replied in Fide after importing. Your copy stays as it is, and the T3 Code version is imported as a separate thread",
};

function StatusBadge({ label }: { label: T3ImportStatusLabel }) {
  return (
    <Badge size="sm" variant={STATUS_VARIANTS[label]} title={STATUS_HINTS[label]}>
      {label}
    </Badge>
  );
}

function threadDate(updatedAt: string | null): string {
  if (!updatedAt) return "";
  const time = Date.parse(updatedAt);
  if (Number.isNaN(time)) return "";
  return Date.now() - time < RELATIVE_DATE_LIMIT_MS
    ? formatRelativeTimeLabel(updatedAt)
    : new Date(time).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

export function FideT3ProjectList({
  environmentId,
  t3Home,
  content,
  threadOptions,
  projects,
  selections,
  onChange,
}: {
  environmentId: EnvironmentId;
  t3Home: string | undefined;
  content: FideT3ImportContentOptions;
  threadOptions: T3ImportThreadOptions;
  projects: ReadonlyArray<T3ImportProject>;
  selections: ProjectSelections;
  onChange: (next: ProjectSelections) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<ProjectId>>(new Set());
  function toggleExpanded(projectId: ProjectId, trigger: HTMLElement) {
    const next = new Set(expanded);
    if (next.has(projectId)) next.delete(projectId);
    else {
      next.add(projectId);
      scrollToImportProject(trigger);
    }
    setExpanded(next);
  }
  return (
    <div className="divide-y">
      {projects.map((project) => {
        const threads = threadSelectionFor(selections, project.sourceProjectId);
        const state = threadSelectionState(threads, project.eligible);
        const count = selectedThreadCount(threads, project.eligible);
        const disabled = !project.eligible;
        const open = !disabled && expanded.has(project.sourceProjectId);
        const status = disabled
          ? skippedSummary({ ...importCounts([project]), alreadyImported: 0 }) ||
            (project.continued
              ? "Separate copies off"
              : project.deleted
                ? "Deleted in Fide"
                : "No threads")
          : null;
        return (
          <div key={project.sourceProjectId} data-import-project="">
            <div className="flex items-center gap-2 rounded-md px-3 hover:bg-muted/40">
              <Checkbox
                aria-label={`Import ${project.title}`}
                disabled={disabled}
                checked={state === "checked"}
                indeterminate={state === "indeterminate"}
                onCheckedChange={() =>
                  onChange(
                    withProjectSelection(
                      selections,
                      project.sourceProjectId,
                      state === "checked" ? NO_THREADS : ALL_THREADS,
                    ),
                  )
                }
              />
              <button
                type="button"
                disabled={disabled}
                aria-expanded={open}
                aria-label={`${open ? "Hide" : "Show"} threads in ${project.title}`}
                className="flex min-w-0 flex-1 items-center gap-2 py-2.5 text-left"
                onClick={(event) => toggleExpanded(project.sourceProjectId, event.currentTarget)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{project.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {disabled ? status : project.workspaceRoot}
                  </span>
                </span>
                {!disabled && (
                  <>
                    <span className="hidden max-w-[45%] flex-wrap justify-end gap-1 sm:flex">
                      {projectStatusBadges(project, threadOptions)
                        .filter((b) => b !== "New")
                        .map((badge) => (
                          <StatusBadge key={badge} label={badge} />
                        ))}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {" "}
                      {state === "indeterminate"
                        ? `${count} of ${project.eligible}`
                        : plural(project.eligible, "thread")}
                    </span>
                  </>
                )}
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "size-4 transition-transform",
                    disabled && "invisible",
                    open && "rotate-90",
                  )}
                />
              </button>
            </div>
            {open ? (
              <ThreadPicker
                environmentId={environmentId}
                t3Home={t3Home}
                content={content}
                threadOptions={threadOptions}
                project={project}
                selection={threads}
                onChange={(next) =>
                  onChange(withProjectSelection(selections, project.sourceProjectId, next))
                }
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function FideT3UpToDate({
  environmentId,
  projects,
  count,
  input,
}: {
  environmentId: EnvironmentId;
  projects: ReadonlyArray<T3ImportProject>;
  count: number;
  input: FideT3ImportSourceInput;
}) {
  const [open, setOpen] = useState(false);
  const current = projects.filter((p) => p.alreadyImported > 0);
  const [selected, setSelected] = useState<ProjectId | null>(null);
  return (
    <div className="border-t">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1.5 bg-muted/40 px-3 py-2.5 text-xs font-medium"
      >
        <ChevronRightIcon aria-hidden className={cn("size-3.5", open && "rotate-90")} />
        {count} up to date
      </button>
      {open && (
        <div className="divide-y text-xs">
          {current.map((p) => {
            const expanded = current.length === 1 || p.sourceProjectId === selected;
            return (
              <div key={p.sourceProjectId}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 py-2 pr-3 pl-8 text-left enabled:hover:bg-muted/40"
                  disabled={current.length === 1}
                  aria-expanded={expanded}
                  onClick={() => setSelected(expanded ? null : p.sourceProjectId)}
                >
                  {current.length > 1 && (
                    <ChevronRightIcon
                      aria-hidden
                      className={cn("size-3.5", expanded && "rotate-90")}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">{p.title}</span>
                  <span className="text-muted-foreground">
                    {plural(p.alreadyImported, "thread")}
                  </span>
                </button>
                {expanded && (
                  <CurrentThreads
                    key={p.revision}
                    environmentId={environmentId}
                    input={{ ...input, sourceProjectId: p.sourceProjectId, upToDateOnly: true }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CurrentThreads({
  environmentId,
  input,
}: {
  environmentId: EnvironmentId;
  input: FideT3ImportListThreadsInput;
}) {
  const [offset, setOffset] = useState(0);
  const page = useEnvironmentQuery(
    listThreads({ environmentId, input: { ...input, offset, limit: THREAD_PAGE_SIZE } }),
  );
  if (page.error)
    return (
      <p role="alert" className="pl-8 text-destructive">
        {page.error}{" "}
        <Button size="xs" variant="outline" onClick={page.refresh}>
          Retry
        </Button>
      </p>
    );
  if (!page.data)
    return (
      <p role="status" className="pl-8 text-muted-foreground">
        Loading threads…
      </p>
    );
  const { upToDate, total, hasMore } = page.data;
  if (!upToDate?.length)
    return (
      <p className="pb-2 pl-8 text-muted-foreground">
        The list changed. Reopen Import to refresh it.
      </p>
    );
  return (
    <div className="space-y-1 px-3 pb-2 pl-8 text-muted-foreground">
      <ul key={offset}>
        {upToDate.map((t) => (
          <li key={t.sourceThreadId} className="py-1 wrap-anywhere">
            {t.title}
          </li>
        ))}
      </ul>
      {(offset > 0 || hasMore) && (
        <div className="flex items-center justify-between">
          <Button
            size="xs"
            variant="ghost"
            disabled={!offset}
            onClick={() => setOffset(offset - THREAD_PAGE_SIZE)}
          >
            Previous
          </Button>
          <span>
            {offset + 1}–{Math.min(offset + THREAD_PAGE_SIZE, total)} of {total}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={!hasMore}
            onClick={() => setOffset(offset + THREAD_PAGE_SIZE)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function ThreadPicker({
  environmentId,
  t3Home,
  content,
  threadOptions,
  project,
  selection,
  onChange,
}: {
  environmentId: EnvironmentId;
  t3Home: string | undefined;
  content: FideT3ImportContentOptions;
  threadOptions: T3ImportThreadOptions;
  project: T3ImportProject;
  selection: ThreadSelection;
  onChange: (next: ThreadSelection) => void;
}) {
  const { filter, setFilter, input } = useThreadFilter();
  const search = useDebouncedValue(filter.query.trim(), SEARCH_DELAY_MS);
  const [pages, setPages] = useState(1);
  const base: FideT3ImportListThreadsInput = {
    ...(t3Home ? { t3Home } : {}),
    sourceProjectId: project.sourceProjectId,
    ...threadOptionsInput(threadOptions, content),
    ...input,
    limit: THREAD_PAGE_SIZE,
  };
  return (
    <div className="space-y-2 border-t bg-muted/20 py-2 pr-3 pl-11">
      <FideT3ThreadFilters
        project={project.title}
        filter={filter}
        onChange={(value) => {
          setFilter(value);
          setPages(1);
        }}
      />
      <div key={JSON.stringify(input)}>
        {search !== filter.query.trim() ? (
          <p role="status" className="py-1.5 text-xs text-muted-foreground">
            Searching…
          </p>
        ) : (
          Array.from({ length: pages }, (_, index) => (
            <ThreadPage
              key={`${search}:${index}`}
              environmentId={environmentId}
              input={{ ...base, offset: index * THREAD_PAGE_SIZE }}
              first={index === 0}
              last={index === pages - 1}
              eligible={project.eligible}
              selection={selection}
              onChange={onChange}
              onLoadMore={() => setPages(pages + 1)}
            />
          ))
        )}
      </div>
    </div>
  );
}

function ThreadPage({
  environmentId,
  input,
  first,
  last,
  eligible,
  selection,
  onChange,
  onLoadMore,
}: {
  environmentId: EnvironmentId;
  input: FideT3ImportListThreadsInput;
  first: boolean;
  last: boolean;
  eligible: number;
  selection: ThreadSelection;
  onChange: (next: ThreadSelection) => void;
  onLoadMore: () => void;
}) {
  const page = useEnvironmentQuery(listThreads({ environmentId, input }));
  if (page.error) {
    return (
      <p role="alert" className="flex items-center gap-2 py-1.5 text-xs text-destructive">
        {page.error}
        <Button variant="outline" size="xs" onClick={page.refresh}>
          Retry
        </Button>
      </p>
    );
  }
  if (!page.data) {
    return (
      <p role="status" className="py-1.5 text-xs text-muted-foreground">
        Loading threads…
      </p>
    );
  }
  const data = page.data;
  return (
    <>
      {first && (input.query || input.date) && page.data.total > 0 && (
        <div className="flex items-center justify-between gap-2 py-1 text-xs">
          <span className="text-muted-foreground">
            {plural(page.data.total, "match", "matches")}
          </span>
          <Button variant="outline" size="xs" onClick={() => onChange(onlyMatchingThreads(data))}>
            Select only matches
          </Button>
        </div>
      )}
      {first && page.data.threads.length === 0 ? (
        <p className="py-1.5 text-xs text-muted-foreground">
          {input.query || input.date ? "No threads match." : "No threads to import."}
        </p>
      ) : null}
      {page.data.threads.map((thread) => (
        <ThreadRow
          key={thread.sourceThreadId}
          field={input.date?.field ?? "updatedAt"}
          thread={thread}
          checked={isThreadSelected(selection, thread.sourceThreadId)}
          onCheckedChange={(checked) =>
            onChange(toggleThread(selection, thread, checked, eligible))
          }
        />
      ))}
      {last && page.data.hasMore ? (
        <div className="py-1.5">
          <Button variant="ghost" size="xs" onClick={onLoadMore}>
            Load more
          </Button>
        </div>
      ) : null}
    </>
  );
}

function ThreadRow({
  field,
  thread,
  checked,
  onCheckedChange,
}: {
  field: "createdAt" | "updatedAt";
  thread: FideT3ImportThreadItem;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const date = threadDate(thread[field]);
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 text-xs hover:bg-muted/50 max-sm:flex-wrap">
      <Checkbox checked={checked} onCheckedChange={(value) => onCheckedChange(Boolean(value))} />
      <span className="min-w-0 flex-1 truncate text-sm max-sm:min-w-24">{thread.title}</span>
      {thread.groupName ? (
        <span className="hidden max-w-32 shrink-0 truncate sm:inline-block rounded-full border px-2 py-px text-muted-foreground">
          {thread.groupName}
        </span>
      ) : null}
      {date ? (
        <span className="shrink-0 tabular-nums text-muted-foreground">
          <span className="sr-only">{field === "createdAt" ? "Started" : "Updated"} </span>
          {date}
        </span>
      ) : null}
      <StatusBadge label={THREAD_STATUS_LABELS[thread.status]} />
    </label>
  );
}
