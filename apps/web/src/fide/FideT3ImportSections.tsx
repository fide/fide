import type {
  FideT3ImportContentOptions,
  FideT3ImportCounts,
  FideT3ImportRunResult,
  FideT3ImportSettingsPreview,
} from "@t3tools/contracts";
import { CheckCircle2Icon, ClockIcon, ChevronRightIcon, ShieldAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Checkbox } from "~/components/ui/checkbox";

import {
  CONTENT_CATEGORIES,
  contentCount,
  groupMissingAttachments,
  importCounts,
  type importOutcome,
  isStaleImportScanError,
  plural,
  settingsCheckState,
  settingsSummary,
  setAllSettings,
  toggleExcluded,
  type SettingsExclusions,
  type T3ImportThreadOptions,
} from "./t3ImportState";

type Counts = ReturnType<typeof importCounts>;

function Disclosure({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 py-0.5 hover:text-foreground">
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 group-open:rotate-90" />
        {summary}
      </summary>
      <div className="space-y-1 pt-1 pl-5 wrap-anywhere">{children}</div>
    </details>
  );
}

export function SkippedSummary({ counts }: { counts: Counts }) {
  if (!counts.active && !counts.ambiguous) return null;
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2 text-xs text-muted-foreground">
      {counts.active > 0 && (
        <span className="inline-flex items-center gap-1.5 py-0.5">
          <ClockIcon aria-hidden className="size-3.5" />
          {counts.active} busy · Retry later
        </span>
      )}
      {counts.ambiguous > 0 && <span>{counts.ambiguous} overlapping</span>}
    </div>
  );
}

interface RepeatOptions {
  counts: { readonly deleted: number; readonly continued: number };
  options: T3ImportThreadOptions;
  onOptionsChange: (next: T3ImportThreadOptions) => void;
}

function RepeatImportOptions({ counts, options, onOptionsChange }: RepeatOptions) {
  if (counts.deleted === 0 && counts.continued === 0) return null;
  return (
    <div className="space-y-2.5">
      {counts.deleted > 0 && (
        <label className="flex cursor-pointer items-start gap-2">
          <Checkbox
            className="mt-0.5"
            checked={options.includeDeleted}
            onCheckedChange={(value) =>
              onOptionsChange({ ...options, includeDeleted: Boolean(value) })
            }
          />
          <span className="text-xs font-medium">
            Deleted in Fide ({counts.deleted})
            <span className="block text-xs text-muted-foreground">
              Include these threads again.
            </span>
          </span>
        </label>
      )}
      {counts.continued > 0 && (
        <label className="flex cursor-pointer items-start gap-2">
          <Checkbox
            className="mt-0.5"
            checked={options.copyContinued}
            onCheckedChange={(value) =>
              onOptionsChange({ ...options, copyContinued: Boolean(value) })
            }
          />
          <span className="text-xs font-medium">
            Changed in both apps ({counts.continued})
            <span className="block text-xs text-muted-foreground">
              Keep Fide replies and add a separate T3 Code copy.
            </span>
          </span>
        </label>
      )}
    </div>
  );
}

export function WhatGetsCopiedCard({
  counts,
  options,
  onOptionsChange,
  itemCounts,
  counting,
  countError,
  onCount,
  onRescan,
  content,
  onContentChange,
  sharedWorktrees,
  threadCount,
  settings,
  settingsError,
  excluded,
  onExcludedChange,
}: RepeatOptions & {
  itemCounts: FideT3ImportCounts | null | undefined;
  counting: boolean;
  countError: string | null;
  onCount: (() => void) | undefined;
  onRescan?: (() => void) | undefined;
  content: FideT3ImportContentOptions;
  onContentChange: (next: FideT3ImportContentOptions) => void;
  sharedWorktrees: boolean;
  threadCount: number;
  settings: FideT3ImportSettingsPreview | null;
  settingsError: string | null;
  excluded: SettingsExclusions;
  onExcludedChange: (next: SettingsExclusions) => void;
}) {
  const importable = settings ? settings.providers.length + settings.servers.length : 0;
  const state = settings ? settingsCheckState(settings, excluded) : "unchecked";
  const staleCountError = isStaleImportScanError(countError);

  return (
    <section className="space-y-3 border-t pt-3">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">What gets copied</h3>
        {onCount && !itemCounts && (
          <button
            type="button"
            disabled={counting}
            onClick={staleCountError && onRescan ? onRescan : onCount}
            className="text-muted-foreground hover:underline"
          >
            {counting
              ? "Counting…"
              : staleCountError && onRescan
                ? "Rescan"
                : countError
                  ? "Retry counts"
                  : "Show counts"}
          </button>
        )}
      </div>
      <div className="space-y-2">
        <label className="flex items-center gap-2">
          <Checkbox checked disabled />
          Messages
          <span className="ml-auto tabular-nums text-muted-foreground">
            {contentCount(itemCounts, "messages")}
          </span>
        </label>
        {CONTENT_CATEGORIES.map(({ key, label }) => (
          <label key={key} className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={content[key]}
              onCheckedChange={(value) => onContentChange({ ...content, [key]: Boolean(value) })}
            />
            {label}
            <span className="ml-auto tabular-nums text-muted-foreground">
              {content[key] && contentCount(itemCounts, key)}
            </span>
          </label>
        ))}
      </div>
      {countError && (
        <p role="alert" className="text-destructive">
          {countError}
        </p>
      )}
      {itemCounts && (
        <p className="text-muted-foreground">
          {itemCounts.partial
            ? "Partial counts. All selected history will be imported."
            : "T3 Code totals for " +
              plural(threadCount, "thread") +
              ", including items already in Fide."}
        </p>
      )}
      {settingsError !== null && (
        <p role="note" className="text-xs text-muted-foreground">
          Could not read provider and MCP settings: {settingsError} You can still import history.
        </p>
      )}
      {settings && importable > 0 ? (
        <label className="flex cursor-pointer items-start gap-2">
          <Checkbox
            className="mt-0.5"
            checked={state === "checked"}
            indeterminate={state === "indeterminate"}
            onCheckedChange={() => onExcludedChange(setAllSettings(settings, state !== "checked"))}
          />
          <span className="text-xs font-medium">
            Providers and MCP servers
            <span className="block text-xs text-muted-foreground">{settingsSummary(settings)}</span>
          </span>
        </label>
      ) : null}
      {settings && (importable > 0 || settings.skipped.length > 0) && (
        <Disclosure summary="Review settings">
          <div className="space-y-3 border-t pt-3">
            {settings.providers.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Providers</p>
                {settings.providers.map((provider) => (
                  <label key={provider.id} className="flex cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={!excluded.providers.has(provider.id)}
                      onCheckedChange={(value) =>
                        onExcludedChange({
                          ...excluded,
                          providers: toggleExcluded(
                            excluded.providers,
                            provider.id,
                            Boolean(value),
                          ),
                        })
                      }
                    />
                    <span className="min-w-0 truncate">{provider.label}</span>
                    {provider.label.toLowerCase() !== provider.driver.toLowerCase() && (
                      <span className="text-xs text-muted-foreground">{provider.driver}</span>
                    )}
                  </label>
                ))}
              </div>
            )}
            {settings.servers.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">MCP servers</p>
                {settings.servers.map((server) => (
                  <label key={server.id} className="flex cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={!excluded.servers.has(server.id)}
                      onCheckedChange={(value) =>
                        onExcludedChange({
                          ...excluded,
                          servers: toggleExcluded(excluded.servers, server.id, Boolean(value)),
                        })
                      }
                    />
                    <span className="min-w-0 truncate">{server.label}</span>
                  </label>
                ))}
              </div>
            )}
            {settings.skipped.length > 0 && (
              <Disclosure summary={`Needs manual setup (${settings.skipped.length})`}>
                {settings.skipped.map((entry) => (
                  <p key={`${entry.kind}:${entry.id}`}>
                    <strong className="font-medium text-foreground">{entry.label}</strong>:{" "}
                    {entry.reason}
                  </p>
                ))}
              </Disclosure>
            )}
          </div>
        </Disclosure>
      )}
      {state !== "unchecked" && (
        <p className="hidden gap-1.5 text-warning-foreground sm:flex">
          <ShieldAlertIcon className="size-3.5 shrink-0" />
          Includes saved keys and commands. Only import from a trusted source.
        </p>
      )}
      {(counts.deleted > 0 || counts.continued > 0) && (
        <div className="space-y-2 border-t pt-3">
          <h3 className="font-medium">Previously imported</h3>
          <RepeatImportOptions
            counts={counts}
            options={options}
            onOptionsChange={onOptionsChange}
          />
        </div>
      )}
      {sharedWorktrees && <p>Removing a shared worktree affects both apps.</p>}
    </section>
  );
}

export function ImportProgress({
  progress,
}: {
  progress: { readonly processed: number; readonly total: number; readonly stopping: boolean };
}) {
  const percent =
    progress.total > 0 ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0;
  return (
    <div className="space-y-2.5 rounded-lg border px-4 py-4" role="status">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium">
          {progress.stopping
            ? "Finishing the current batch…"
            : `Importing ${progress.processed} of ${plural(progress.total, "thread")}…`}
        </span>
        <span className="tabular-nums text-muted-foreground">{percent}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full bg-primary transition-[width] duration-150 motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        You can stop or close this window. Imported threads stay, and you can import the rest later.
      </p>
    </div>
  );
}

export function ImportResultSummary({
  result,
  summary,
}: {
  result: FideT3ImportRunResult;
  summary: ReturnType<typeof importOutcome>;
}) {
  const { lines, remaining, unreadable, skipped } = summary;
  return (
    <div data-import-summary="" className="space-y-4" role="status">
      {(lines.length > 0 || remaining > 0) && (
        <div className="space-y-2 rounded-lg border p-3">
          {lines.map((line) => (
            <p key={line} className="flex items-center gap-2">
              <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {line}
            </p>
          ))}
          {remaining > 0 && (
            <p className="flex items-center gap-2 font-medium">
              <ClockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {plural(remaining, "thread")} remaining
            </p>
          )}
        </div>
      )}
      {remaining > 0 && (
        <p className="text-muted-foreground">
          Continue here or close and import the rest later. Your progress is saved.
        </p>
      )}
      <div className="space-y-3">
        {unreadable > 0 && <p>Fide couldn’t read {plural(unreadable, "thread")} from T3 Code.</p>}
        {skipped > 0 && (
          <p>
            {plural(skipped, "selected thread")} {skipped === 1 ? "was" : "were"} skipped. Reopen
            Import to check availability.
          </p>
        )}
        {result.missingAttachments.length > 0 && (
          <Disclosure
            summary={`${plural(result.missingAttachments.length, "attachment")} unavailable`}
          >
            <p>Restore these files in T3 Code and import again.</p>
            {groupMissingAttachments(result.missingAttachments).map((line) => (
              <p key={line.text}>
                {line.text}
                {line.count > 1 ? ` (${line.count})` : ""}
              </p>
            ))}
          </Disclosure>
        )}
        {result.skippedSettings.length > 0 && (
          <Disclosure
            summary={`${plural(result.skippedSettings.length, "setting")} ${result.skippedSettings.length === 1 ? "needs" : "need"} manual setup`}
          >
            {result.skippedSettings.map((entry) => (
              <p key={`${entry.kind}:${entry.id}`}>
                {entry.label}: {entry.reason}
              </p>
            ))}
          </Disclosure>
        )}
      </div>
    </div>
  );
}
