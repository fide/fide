import type { FidePluginsReadFileResult } from "@t3tools/contracts";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { CheckIcon, CopyIcon, FileIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";

import { FideCopyablePath, joinFullPath } from "../FideCopyablePath";
import type { ToolsDetailEnvironment } from "./FideToolsDetailPage";
import { formatByteSize } from "./mcpToolSchema";

/** What the viewer shows: a file being read, the file it read, or why it could not. */
export type CodeViewerState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly file: FidePluginsReadFileResult }
  | { readonly kind: "failed"; readonly message: string };

/** A file the picker lists; `label` replaces the path as its name, and `size` is shown when known. */
export interface CodeFileEntry {
  readonly path: string;
  readonly label?: string | undefined;
  readonly size?: number | undefined;
}

export interface CodePaneProps {
  readonly state: CodeViewerState;
  /** Files the user can switch between; a single-file view passes none. */
  readonly files?: readonly CodeFileEntry[] | undefined;
  /** Folder root for resolving relative `file.path` entries into a full copyable path. */
  readonly rootPath?: string | undefined;
  readonly selectedPath?: string | undefined;
  readonly onSelectPath?: ((path: string) => void) | undefined;
  readonly emptyText?: string | undefined;
  /** Extra controls in the open file's toolbar, after Copy. */
  readonly headerActions?: ReactNode;
}

/** Read-only code view with an optional file picker, for plugin, skill and MCP server files. */
export function FideCodePane({
  state,
  files,
  rootPath,
  selectedPath,
  onSelectPath,
  emptyText,
  headerActions,
}: CodePaneProps) {
  // A lone file needs no picker once it is open, but must stay choosable until then.
  const showPicker =
    files !== undefined &&
    onSelectPath !== undefined &&
    (files.length > 1 || (files.length === 1 && state.kind === "idle"));
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-3 sm:grid sm:gap-3",
        showPicker && "sm:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)]",
      )}
    >
      {showPicker ? (
        <nav
          aria-label="Files"
          className="max-h-32 shrink-0 overflow-auto rounded-lg border border-border/60 sm:max-h-none"
        >
          <ul className="py-1">
            {files.map((file) => {
              const active = file.path === selectedPath;
              return (
                <li key={file.path}>
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1 text-left text-xs outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      active && "bg-accent text-accent-foreground",
                    )}
                    onClick={() => onSelectPath(file.path)}
                  >
                    <FileIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {file.label ?? file.path}
                    </span>
                    {file.size !== undefined ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        {formatByteSize(file.size)}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
      <CodeBody
        state={state}
        rootPath={rootPath}
        emptyText={emptyText}
        headerActions={headerActions}
      />
    </div>
  );
}

function CodeBody({
  state,
  rootPath,
  emptyText,
  headerActions,
}: {
  readonly state: CodeViewerState;
  readonly rootPath: string | undefined;
  readonly emptyText: string | undefined;
  readonly headerActions: ReactNode;
}) {
  if (state.kind === "loading") {
    return (
      <div className="flex min-h-40 flex-1 items-center justify-center gap-2 rounded-lg border border-border/60 text-sm text-muted-foreground">
        <Spinner className="size-4" />
        Reading file…
      </div>
    );
  }
  if (state.kind === "failed") {
    return (
      <p
        role="alert"
        className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
      >
        {state.message}
      </p>
    );
  }
  if (state.kind === "idle") {
    return (
      <p className="flex min-h-40 flex-1 items-center justify-center rounded-lg border border-border/60 text-sm text-muted-foreground">
        {emptyText ?? "Choose a file to view it."}
      </p>
    );
  }
  return <LoadedCode file={state.file} rootPath={rootPath} headerActions={headerActions} />;
}

const MARKDOWN_PATH = /\.(?:md|mdx|markdown)$/i;
const FRONTMATTER_BLOCK = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const FRONTMATTER_FIELD = /^([A-Za-z][\w-]*):[ \t]+(\S.*)$/;

/** Single-line `key: value` pairs of leading frontmatter; nested or multi-line YAML is skipped. */
function frontmatterFields(markdown: string): ReadonlyArray<readonly [string, string]> {
  const block = FRONTMATTER_BLOCK.exec(markdown)?.[1];
  if (block === undefined) return [];
  return block.split(/\r?\n/).flatMap((line) => {
    const match = FRONTMATTER_FIELD.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) return [];
    const value = match[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    return value.length > 0 ? [[match[1], value] as const] : [];
  });
}

function MarkdownPreview({ content }: { readonly content: string }) {
  const fields = frontmatterFields(content);
  return (
    <div className="min-h-40 flex-1 overflow-auto rounded-lg border border-border/60 bg-background/60 px-5 py-4">
      {fields.length > 0 ? (
        <dl className="mb-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md bg-muted/40 px-3 py-2 text-xs">
          {fields.map(([key, value]) => (
            <div key={key} className="col-span-2 grid grid-cols-subgrid">
              <dt className="font-mono text-muted-foreground">{key}</dt>
              <dd className="min-w-0 break-words text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <ChatMarkdown text={maskMarkdownFrontmatter(content)} cwd={undefined} />
    </div>
  );
}

function LoadedCode({
  file,
  rootPath,
  headerActions,
}: {
  readonly file: FidePluginsReadFileResult;
  readonly rootPath: string | undefined;
  readonly headerActions: ReactNode;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [markdownView, setMarkdownView] = useState<"preview" | "raw">("preview");
  const isMarkdown = MARKDOWN_PATH.test(file.path);
  const showPreview = isMarkdown && markdownView === "preview";
  const fullPath = joinFullPath(rootPath ?? file.root, file.path);
  const lineCount = file.content.split("\n").length;
  const gutter = Array.from({ length: lineCount }, (_, index) => index + 1).join("\n");
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <FideCopyablePath path={fullPath} />
        </div>
        <span className="shrink-0 text-xs text-muted-foreground">{formatByteSize(file.size)}</span>
        {isMarkdown ? (
          <ToggleGroup
            aria-label="Markdown view"
            variant="segmented"
            value={[markdownView]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "preview" || value === "raw") setMarkdownView(value);
            }}
          >
            <Toggle value="preview">Preview</Toggle>
            <Toggle value="raw">Raw</Toggle>
          </ToggleGroup>
        ) : null}
        <Button
          size="xs"
          variant="outline"
          onClick={() => copyToClipboard(file.content, undefined)}
        >
          {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          {isCopied ? "Copied" : "Copy"}
        </Button>
        {headerActions}
      </div>
      {file.truncated ? (
        <p className="rounded-md border border-warning/30 bg-warning/8 px-2.5 py-1.5 text-xs text-warning-foreground">
          Showing first 128 KB of this file.
        </p>
      ) : null}
      {showPreview ? (
        <MarkdownPreview content={file.content} />
      ) : (
        <div className="flex min-h-40 flex-1 overflow-auto rounded-lg border border-border/60 bg-muted/40">
          <pre
            aria-hidden
            className="sticky left-0 shrink-0 select-none border-r border-border/50 bg-muted/60 px-2 py-2.5 text-right font-mono text-2xs leading-5 text-muted-foreground/70"
          >
            {gutter}
          </pre>
          <pre className="min-w-0 flex-1 px-3 py-2.5 font-mono text-2xs leading-5 text-foreground">
            {file.content}
          </pre>
        </div>
      )}
    </div>
  );
}

/** A dialog around `FideCodePane`, or around `children` for dialogs that show more than code. */
export function FideCodeViewerDialog({
  open,
  onOpenChange,
  title,
  environment,
  subtitle,
  titleActions,
  children,
  ...pane
}: CodePaneProps & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly environment?: ToolsDetailEnvironment | undefined;
  readonly subtitle?: ReactNode;
  /** Controls for the whole dialog's subject, beside the title; per-file ones go in `headerActions`. */
  readonly titleActions?: ReactNode;
  readonly children?: ReactNode;
}) {
  const titleNode = (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <span className="min-w-0 truncate">{title}</span>
      {environment !== undefined ? (
        <Badge size="sm" variant="outline">
          {environment.machineKind ? (
            <EnvironmentMachineIcon
              aria-hidden
              kind={environment.machineKind}
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span>{environment.label}</span>
        </Badge>
      ) : null}
    </span>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-5xl sm:h-[min(48rem,calc(100dvh-4rem))]">
        <DialogHeader>
          {titleActions ? (
            // The end padding keeps the actions clear of the popup's close button.
            <div className="flex min-w-0 items-center gap-3 pe-8">
              <DialogTitle className="min-w-0 flex-1">{titleNode}</DialogTitle>
              <div className="flex shrink-0 items-center gap-2">{titleActions}</div>
            </div>
          ) : (
            <DialogTitle>{titleNode}</DialogTitle>
          )}
          {subtitle ? (
            <DialogDescription>
              <span className="break-all font-mono text-xs">{subtitle}</span>
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col px-6 pb-6">
          {children ?? <FideCodePane {...pane} />}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
