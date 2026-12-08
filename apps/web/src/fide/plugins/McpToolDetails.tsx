import type { FidePluginMcpTool } from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  PencilIcon,
  PlayIcon,
  Undo2Icon,
} from "lucide-react";
import { useState, type SyntheticEvent } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";

import { firstLine, formatToolSchema, mcpToolParameters } from "./mcpToolSchema";
import { McpToolRunner, type CallTool } from "./McpToolRunner";

const COLLAPSED_TOOL_LIMIT = 5;

interface ToolSwitches {
  /** Raw tool names turned off. */
  readonly disabledTools?: ReadonlySet<string> | undefined;
  /** Raw tool names whose switch is saving. */
  readonly togglingTools?: ReadonlySet<string> | undefined;
  /** Shows a switch per tool when given. */
  readonly onToggleTool?: ((toolName: string, enabled: boolean) => void) | undefined;
  /** Shows a "Try tool" runner per tool when given. */
  readonly onCallTool?: CallTool | undefined;
  /** Raw tool names whose description override is saving. */
  readonly savingDescriptions?: ReadonlySet<string> | undefined;
  /** Optional per-tool info badges (e.g. project override indicators), keyed by tool name. */
  readonly toolBadges?:
    | ReadonlyMap<string, { readonly label: string; readonly tooltip?: string | undefined }>
    | undefined;
  /**
   * Shows Edit and Reset for each description when given. Resolves to an error message, or null
   * once saved; a null description restores the server's own.
   */
  readonly onSaveDescription?:
    | ((toolName: string, description: string | null) => Promise<string | null>)
    | undefined;
}

/** An MCP server's tools, each expandable to what the model gets: name, description, parameters, schema. */
export function McpToolDetails({
  tools,
  defaultShowAll = false,
  ...controls
}: ToolSwitches & {
  readonly tools: readonly FidePluginMcpTool[];
  readonly defaultShowAll?: boolean | undefined;
}) {
  const [showAll, setShowAll] = useState(defaultShowAll);
  const visible = showAll ? tools : tools.slice(0, COLLAPSED_TOOL_LIMIT);
  const hidden = tools.length - visible.length;
  return (
    <div className="space-y-1">
      <ul className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60">
        {visible.map((tool) => (
          <li key={tool.modelName}>
            <McpToolItem tool={tool} {...controls} />
          </li>
        ))}
      </ul>
      {tools.length > COLLAPSED_TOOL_LIMIT ? (
        <Button size="xs" variant="ghost-muted" onClick={() => setShowAll((current) => !current)}>
          {showAll ? "Show fewer tools" : `Show ${hidden} more ${hidden === 1 ? "tool" : "tools"}`}
        </Button>
      ) : null}
    </div>
  );
}

// The switch sits inside `<summary>`; without this its clicks and keys would also open or close the row.
const keepFromSummary = (event: SyntheticEvent) => {
  event.stopPropagation();
  if (event.type === "click") event.preventDefault();
};

function McpToolItem({
  tool,
  disabledTools,
  togglingTools,
  onToggleTool,
  onCallTool,
  savingDescriptions,
  toolBadges,
  onSaveDescription,
}: ToolSwitches & { readonly tool: FidePluginMcpTool }) {
  const parameters = mcpToolParameters(tool.inputSchema);
  const summary = firstLine(tool.description);
  const off = disabledTools?.has(tool.name) === true;
  const toolBadge = toolBadges?.get(tool.name);
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "truncate font-mono text-xs",
                off ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {tool.name}
            </span>
            {off ? <span className="shrink-0 text-2xs text-muted-foreground">Off</span> : null}
            {tool.originalDescription !== undefined ? (
              <Badge size="sm" variant="info" className="shrink-0">
                Overridden
              </Badge>
            ) : null}
            {toolBadge !== undefined ? (
              toolBadge.tooltip !== undefined ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="inline-flex shrink-0" onClick={keepFromSummary}>
                        <Badge size="sm" variant="info">
                          {toolBadge.label}
                        </Badge>
                      </span>
                    }
                  />
                  <TooltipPopup side="top">{toolBadge.tooltip}</TooltipPopup>
                </Tooltip>
              ) : (
                <Badge size="sm" variant="info" className="shrink-0">
                  {toolBadge.label}
                </Badge>
              )
            ) : null}
            {tool.modelName !== tool.name ? (
              <span className="hidden truncate font-mono text-2xs text-muted-foreground sm:inline">
                {tool.modelName}
              </span>
            ) : null}
          </span>
          {summary ? (
            <span className="block truncate text-xs text-muted-foreground">{summary}</span>
          ) : null}
        </span>
        <Badge size="sm" variant="outline" className="shrink-0">
          {parameters.length} {parameters.length === 1 ? "param" : "params"}
        </Badge>
        {onToggleTool !== undefined ? (
          <span className="flex shrink-0" onClick={keepFromSummary} onKeyDown={keepFromSummary}>
            <Switch
              size="sm"
              checked={!off}
              disabled={togglingTools?.has(tool.name) === true}
              aria-label={`${off ? "Turn on" : "Turn off"} ${tool.name}`}
              onCheckedChange={(checked) => onToggleTool(tool.name, checked)}
            />
          </span>
        ) : null}
      </summary>
      <McpToolBody
        tool={tool}
        parameters={parameters}
        onCallTool={onCallTool}
        savingDescription={savingDescriptions?.has(tool.name) === true}
        onSaveDescription={onSaveDescription}
      />
    </details>
  );
}

function McpToolBody({
  tool,
  parameters,
  onCallTool,
  savingDescription,
  onSaveDescription,
}: {
  readonly tool: FidePluginMcpTool;
  readonly parameters: ReturnType<typeof mcpToolParameters>;
  readonly onCallTool: CallTool | undefined;
  readonly savingDescription: boolean;
  readonly onSaveDescription: ToolSwitches["onSaveDescription"];
}) {
  const schema = formatToolSchema(tool.inputSchema);
  const [trying, setTrying] = useState(false);
  return (
    <div className="space-y-3 border-t border-border/50 bg-muted/20 px-3 py-3 text-xs sm:px-4">
      <div className="space-y-0.5">
        <p className="text-muted-foreground">Name the model sees</p>
        <code className="break-all font-mono text-foreground">{tool.modelName}</code>
      </div>
      <ToolDescription
        tool={tool}
        saving={savingDescription}
        onSaveDescription={onSaveDescription}
      />
      <div className="space-y-1">
        <p className="text-muted-foreground">Parameters</p>
        {parameters.length === 0 ? (
          <p className="text-foreground">None.</p>
        ) : (
          <ul className="space-y-1.5">
            {parameters.map((parameter) => (
              <li key={parameter.name}>
                <span className="flex flex-wrap items-center gap-1.5">
                  <code className="font-mono text-foreground">{parameter.name}</code>
                  <span className="text-muted-foreground">{parameter.typeLabel}</span>
                  {parameter.required ? (
                    <Badge size="sm" variant="outline">
                      required
                    </Badge>
                  ) : null}
                </span>
                {parameter.description ? (
                  <p className="text-muted-foreground">{parameter.description}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      {schema !== undefined ? <SchemaBlock schema={schema} /> : null}
      {onCallTool !== undefined ? (
        <div className="space-y-2">
          <Button
            size="xs"
            variant={trying ? "secondary" : "outline"}
            aria-expanded={trying}
            onClick={() => setTrying((current) => !current)}
          >
            <PlayIcon className="size-3" />
            Try tool
          </Button>
          {trying ? <McpToolRunner tool={tool} onCallTool={onCallTool} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function ToolDescription({
  tool,
  saving,
  onSaveDescription,
}: {
  readonly tool: FidePluginMcpTool;
  readonly saving: boolean;
  readonly onSaveDescription: ToolSwitches["onSaveDescription"];
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const overridden = tool.originalDescription !== undefined;

  const save = (description: string | null) => {
    if (onSaveDescription === undefined) return;
    setError(null);
    void onSaveDescription(tool.name, description).then((problem) => {
      if (problem !== null) {
        setError(problem);
        return;
      }
      setDraft(null);
    });
  };

  const editing = draft !== null && onSaveDescription !== undefined;
  const unchanged = draft !== null && draft.trim() === (tool.description ?? "").trim();

  return (
    <div className="space-y-1">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <p className="text-muted-foreground">Description</p>
        {onSaveDescription !== undefined && !editing ? (
          <span className="flex items-center gap-1">
            {overridden ? (
              <Button size="xs" variant="ghost-muted" disabled={saving} onClick={() => save(null)}>
                {saving ? <Spinner className="size-3" /> : <Undo2Icon className="size-3" />}
                Reset
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={saving}
              onClick={() => {
                setError(null);
                setDraft(tool.description ?? "");
              }}
            >
              <PencilIcon className="size-3" />
              Edit
            </Button>
          </span>
        ) : null}
      </div>
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!unchanged && draft.trim() !== "") save(draft);
          }}
        >
          <Textarea
            size="sm"
            rows={3}
            value={draft}
            aria-label={`Description of ${tool.name}`}
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
            autoFocus
          />
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setError(null);
                setDraft(null);
              }}
            >
              Cancel
            </Button>
            {overridden ? (
              <Button size="xs" variant="outline" disabled={saving} onClick={() => save(null)}>
                Reset to original
              </Button>
            ) : null}
            <Button size="xs" type="submit" disabled={saving || unchanged || draft.trim() === ""}>
              {saving ? <Spinner className="size-3" /> : null}
              Save
            </Button>
          </div>
        </form>
      ) : (
        <p className="whitespace-pre-wrap text-foreground">
          {tool.description?.trim() || "No description."}
        </p>
      )}
      {overridden && !editing ? (
        <p className="whitespace-pre-wrap text-muted-foreground">
          Original: {tool.originalDescription?.trim() || "No description."}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function SchemaBlock({ schema }: { readonly schema: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground">JSON Schema</p>
        <Button size="xs" variant="ghost-muted" onClick={() => copyToClipboard(schema, undefined)}>
          {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          {isCopied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="max-h-60 overflow-auto rounded-md border border-border/60 bg-muted/40 p-2.5 font-mono text-2xs">
        {schema}
      </pre>
    </div>
  );
}
