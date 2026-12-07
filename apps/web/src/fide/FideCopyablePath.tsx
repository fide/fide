import { isAbsolutePath, isWindowsAbsolutePath } from "@t3tools/shared/path";
import { CheckIcon, CopyIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";

/**
 * Resolves a file path against its containing folder so 1-click copy always puts a full path
 * on the clipboard, preserving Windows vs. POSIX separators from `root`.
 */
export function joinFullPath(root: string | undefined, filePath: string): string {
  if (filePath.length === 0) return root ?? "";
  if (isAbsolutePath(filePath) || root === undefined || root.length === 0) return filePath;
  const useBackslash = isWindowsAbsolutePath(root) || (root.includes("\\") && !root.includes("/"));
  const sep = useBackslash ? "\\" : "/";
  const normalizedRoot = root.replace(/[\\/]+$/, "");
  const normalizedChild = filePath
    .replace(/^(?:\.[\\/])+/, "")
    .replace(/^[\\/]+/, "")
    .replaceAll(useBackslash ? "/" : "\\", sep);
  if (normalizedChild.length === 0) return normalizedRoot || sep;
  if (normalizedRoot.length === 0) return `${sep}${normalizedChild}`;
  return `${normalizedRoot}${sep}${normalizedChild}`;
}

/**
 * Monospace filesystem path that copies the full path to the clipboard on a single click.
 * Optionally renders a shorter `displayPath` (e.g. folder-relative) while still copying `path`.
 */
export function FideCopyablePath({
  path,
  displayPath,
  truncate = false,
  className,
}: {
  /** Full path written to the clipboard on click. */
  readonly path: string;
  /** Visible text when shorter than `path` (defaults to `path`). */
  readonly displayPath?: string | undefined;
  /** Single-line ellipsis truncation instead of wrapping across lines. */
  readonly truncate?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const visible = displayPath ?? path;
  const showsRelative = visible !== path;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={`Copy full path ${path}`}
            onClick={() => copyToClipboard(path, undefined)}
            className={cn(
              "group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left font-mono text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              className,
            )}
          />
        }
      >
        <span className={cn("min-w-0", truncate ? "truncate" : "break-all")}>{visible}</span>
        {isCopied ? (
          <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
        ) : (
          <CopyIcon
            aria-hidden
            className="size-3 shrink-0 opacity-60 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          />
        )}
      </TooltipTrigger>
      <TooltipPopup side="bottom" align="start">
        <div className="max-w-md space-y-0.5 text-xs">
          <p>{isCopied ? "Copied full path" : "Copy full path"}</p>
          {showsRelative ? (
            <p className="break-all font-mono text-2xs text-muted-foreground">{path}</p>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
