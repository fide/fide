import { CalendarDaysIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { EMPTY_FILTER, threadFilterInput, type ThreadFilter } from "./t3ImportState";

export function useThreadFilter() {
  const [filter, setFilter] = useState<ThreadFilter>(EMPTY_FILTER);
  const input = threadFilterInput(filter);
  return { filter, setFilter, input, active: Boolean(input.query || input.date) };
}

export function FideT3ThreadFilters({
  filter,
  onChange,
  project,
}: {
  filter: ThreadFilter;
  onChange: (value: ThreadFilter) => void;
  project: string;
}) {
  const [dates, setDates] = useState(Boolean(filter.from || filter.through));
  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            value={filter.query}
            placeholder="Search threads or groups…"
            aria-label={`Search threads in ${project}`}
            onChange={(event) => onChange({ ...filter, query: event.target.value })}
          />
        </div>
        <Button
          size="xs"
          variant="outline"
          aria-expanded={dates}
          onClick={() => {
            if (dates) onChange({ ...filter, from: "", through: "" });
            setDates(!dates);
          }}
        >
          <CalendarDaysIcon aria-hidden className="size-3.5" /> Date
        </Button>
        {(filter.query || filter.from || filter.through) && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              onChange(EMPTY_FILTER);
              setDates(false);
            }}
          >
            Clear
          </Button>
        )}
      </div>
      {dates && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border p-0.5" role="group" aria-label="Filter date">
            {(["createdAt", "updatedAt"] as const).map((field) => (
              <button
                key={field}
                type="button"
                aria-pressed={filter.field === field}
                className="rounded px-2 py-1 text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                onClick={() => onChange({ ...filter, field })}
              >
                {field === "createdAt" ? "Started" : "Updated"}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-1">
            From{" "}
            <input
              type="date"
              className="min-w-0 rounded border bg-background px-1 py-1"
              value={filter.from}
              max={filter.through}
              onChange={(event) => onChange({ ...filter, from: event.target.value })}
            />
          </label>
          <label className="flex items-center gap-1">
            Through{" "}
            <input
              type="date"
              className="min-w-0 rounded border bg-background px-1 py-1"
              value={filter.through}
              min={filter.from}
              onChange={(event) => onChange({ ...filter, through: event.target.value })}
            />
          </label>
          {filter.from && filter.through && filter.from > filter.through && (
            <span role="alert" className="text-destructive">
              End date must be on or after the start date.
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function scrollToImportProject(trigger: HTMLElement) {
  const row = trigger.closest<HTMLElement>("[data-import-project]");
  const list = row?.closest<HTMLElement>("[data-import-projects]");
  if (!row || !list) return;
  requestAnimationFrame(() => {
    if (!row.isConnected) return;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth";
    const top = list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTo({ top, behavior });
  });
}
