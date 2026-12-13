import type { EnvironmentMachineKind } from "@t3tools/contracts";
import { ArrowLeftIcon, ChevronDownIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useState, useRef } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { Button } from "~/components/ui/button";
import { DialogTitle, DialogDescription } from "~/components/ui/dialog";
import { cn } from "~/lib/utils";
import { plural } from "./t3ImportState";

export function FideImportWorkspace(props: {
  title: string;
  label: string;
  machineKind: EnvironmentMachineKind;
  unit: "project" | "folder";
  total: number;
  threads: number;
  selected: number;
  selectedThreads: number;
  onBack: (() => void) | undefined;
  updatedAt: number;
  refreshing: boolean;
  onRefresh: (() => void) | undefined;
  search: string;
  placeholder: string;
  onSearch: (value: string) => void;
  toolbar: ReactNode;
  options: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const totals = (items: number, threads: number) =>
    plural(items, props.unit) + " · " + plural(threads, "thread");
  return (
    <>
      <div className="flex flex-row flex-wrap items-center gap-x-3 gap-y-0 border-b px-5 py-4 pr-12">
        {props.onBack && (
          <Button variant="ghost" size="xs" aria-label="Back" onClick={props.onBack}>
            <ArrowLeftIcon />
          </Button>
        )}
        <DialogTitle>{props.title}</DialogTitle>
        <span className="text-xs text-muted-foreground">{totals(props.total, props.threads)}</span>
        <DialogDescription className="sr-only">
          Choose what to import into Fide on {props.label}.
        </DialogDescription>
      </div>
      <div
        data-import-workspace=""
        className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] text-sm sm:grid-cols-[16rem_minmax(0,1fr)] sm:grid-rows-1"
      >
        <aside className="flex min-h-0 min-w-0 flex-col bg-muted/20 text-xs max-sm:max-h-[32dvh] max-sm:border-b sm:border-r">
          <div className="flex items-center gap-2 px-4 pt-3 max-sm:py-1.5">
            <EnvironmentMachineIcon
              kind={props.machineKind}
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="truncate text-sm font-medium">{props.label}</span>
            <Button
              className="ml-auto sm:hidden"
              variant="ghost"
              size="xs"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              Options
              <ChevronDownIcon className={open ? "rotate-180" : ""} />
            </Button>
          </div>
          <div className={cn("flex min-h-0 flex-1 flex-col", !open && "max-sm:hidden")}>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
              {props.options}
              <p className="text-xs text-muted-foreground">
                Anyone with project access can read imported threads and files.
              </p>
            </div>
            <div className="flex items-center justify-between gap-1 border-t px-4 py-2 text-muted-foreground">
              <span role="status">
                {props.refreshing
                  ? "Refreshing…"
                  : props.updatedAt > 0
                    ? "Scanned " +
                      new Date(props.updatedAt).toLocaleTimeString(undefined, {
                        hour: "numeric",
                        minute: "2-digit",
                      })
                    : null}
              </span>
              <Button
                variant="ghost"
                size="xs"
                disabled={props.refreshing || !props.onRefresh}
                onClick={props.onRefresh}
              >
                <RefreshCwIcon />
                Refresh
              </Button>
            </div>
          </div>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-col">
          <div className="flex items-center gap-2 px-4 py-3">
            <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border bg-background/50 px-2.5 focus-within:ring-inset focus-within:ring-2 focus-within:ring-ring">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                type="search"
                aria-label={props.placeholder}
                placeholder={props.placeholder}
                value={props.search}
                onChange={(event) => {
                  props.onSearch(event.target.value);
                  list.current?.scrollTo(0, 0);
                }}
                className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </label>
            {props.toolbar}
          </div>
          <div
            ref={list}
            data-import-projects=""
            aria-busy={props.refreshing}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3"
          >
            {props.children}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
        <span role="status" className="mr-auto text-xs font-medium tabular-nums max-sm:w-full">
          {totals(props.selected, props.selectedThreads)} selected
        </span>
        {props.actions}
      </div>
    </>
  );
}
