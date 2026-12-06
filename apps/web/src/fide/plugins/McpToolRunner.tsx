import type { FidePluginMcpTool, FidePluginsCallToolResult } from "@t3tools/contracts";
import { CheckIcon, CopyIcon, PlayIcon } from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

import {
  defaultArgsFromSchema,
  formatToolCallOutputAsJson,
  formatToolCallOutputAsText,
  parseToolFormValues,
  toolFormValues,
  type ToolFormParam,
  type ToolFormValues,
} from "./mcpToolSchema";

export type ToolCallOutcome =
  | { readonly ok: true; readonly result: FidePluginsCallToolResult }
  | { readonly ok: false; readonly error: string };

export type CallTool = (
  toolName: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<ToolCallOutcome>;

const UNSET_ENUM = "__unset__";

/** Runs one MCP tool with arguments from a form built from its schema, or from raw JSON. */
export function McpToolRunner({
  tool,
  onCallTool,
}: {
  readonly tool: FidePluginMcpTool;
  readonly onCallTool: CallTool;
}) {
  const [{ args: defaults, params }] = useState(() => defaultArgsFromSchema(tool.inputSchema));
  const hasDefaults = Object.keys(defaults).length > 0;
  const [mode, setMode] = useState<"form" | "json">(() =>
    params.every((param) => param.kind !== "json") ? "form" : "json",
  );
  const [formValues, setFormValues] = useState<ToolFormValues>(() =>
    toolFormValues(params, defaults),
  );
  const [jsonText, setJsonText] = useState(() => JSON.stringify(defaults, null, 2));
  const [inputError, setInputError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<ToolCallOutcome | null>(null);

  const switchMode = (next: "form" | "json") => {
    if (next === mode) return;
    setInputError(null);
    if (next === "json") {
      const parsed = parseToolFormValues(params, formValues);
      setJsonText(JSON.stringify(parsed.ok ? parsed.value : defaults, null, 2));
    } else {
      const parsed = parseJsonArgs(jsonText);
      if (parsed.ok) setFormValues(toolFormValues(params, parsed.value));
    }
    setMode(next);
  };

  const fillDefaults = () => {
    setInputError(null);
    setFormValues(toolFormValues(params, defaults));
    setJsonText(JSON.stringify(defaults, null, 2));
  };

  const run = () => {
    const parsed =
      mode === "form" ? parseToolFormValues(params, formValues) : parseJsonArgs(jsonText);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    setInputError(null);
    setRunning(true);
    void onCallTool(tool.name, parsed.value).then((next) => {
      setOutcome(next);
      setRunning(false);
    });
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/60 bg-background/60 p-3">
      <ToggleGroup
        aria-label="Arguments"
        variant="segmented"
        value={[mode]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "form" || value === "json") switchMode(value);
        }}
      >
        <Toggle value="form">Form</Toggle>
        <Toggle value="json">JSON</Toggle>
      </ToggleGroup>

      {mode === "json" ? (
        <div className="font-mono">
          <Textarea
            aria-label="Arguments as JSON"
            size="sm"
            rows={6}
            spellCheck={false}
            value={jsonText}
            onChange={(event) => setJsonText(event.target.value)}
          />
        </div>
      ) : params.length === 0 ? (
        <p className="text-muted-foreground">This tool takes no arguments.</p>
      ) : (
        <div className="grid gap-3">
          {params.map((param) => (
            <ParamField
              key={param.name}
              param={param}
              value={formValues[param.name]}
              onChange={(value) =>
                setFormValues((current) => ({ ...current, [param.name]: value }))
              }
            />
          ))}
        </div>
      )}

      {inputError !== null ? (
        <p role="alert" className="text-destructive-foreground">
          {inputError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" disabled={running} onClick={run}>
          {running ? <Spinner className="size-3" /> : <PlayIcon className="size-3" />}
          {running ? "Running…" : "Run tool"}
        </Button>
        {hasDefaults ? (
          <Button size="xs" variant="outline" disabled={running} onClick={fillDefaults}>
            Fill defaults
          </Button>
        ) : null}
      </div>

      {outcome !== null ? <ToolOutput outcome={outcome} /> : null}
    </div>
  );
}

function parseJsonArgs(
  text: string,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  if (text.trim() === "") return { ok: true, value: {} };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "Arguments must be valid JSON." };
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? { ok: true, value: value as Record<string, unknown> }
    : { ok: false, error: "Arguments must be a JSON object." };
}

function ParamField({
  param,
  value,
  onChange,
}: {
  readonly param: ToolFormParam;
  readonly value: ToolFormValues[string];
  readonly onChange: (value: ToolFormValues[string]) => void;
}) {
  const id = useId();
  const label = (
    <span className="flex flex-wrap items-center gap-1.5">
      <code className="font-mono text-foreground">{param.name}</code>
      {param.required ? <span className="text-destructive-foreground">*</span> : null}
      <span className="font-normal text-muted-foreground">{param.kind}</span>
    </span>
  );
  const description = param.description ? (
    <p className="text-muted-foreground">{param.description}</p>
  ) : null;

  if (param.kind === "boolean") {
    return (
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <Switch
            id={id}
            size="sm"
            checked={value === true}
            onCheckedChange={(checked) => onChange(checked)}
          />
          <Label htmlFor={id}>{label}</Label>
        </div>
        {description}
      </div>
    );
  }

  const text = typeof value === "string" ? value : "";
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>{label}</Label>
      {param.kind === "enum" ? (
        <Select
          value={text === "" ? UNSET_ENUM : text}
          onValueChange={(next) => onChange(next === null || next === UNSET_ENUM ? "" : next)}
        >
          <SelectTrigger id={id} size="sm">
            <SelectValue>
              {text === "" ? (param.required ? "Choose a value" : "Not set") : text}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {param.required ? null : <SelectItem value={UNSET_ENUM}>Not set</SelectItem>}
            {(param.enumValues ?? []).map((option) => {
              const encoded = JSON.stringify(option);
              return (
                <SelectItem key={encoded} value={encoded}>
                  <code className="font-mono">{encoded}</code>
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
      ) : param.kind === "json" ? (
        <div className="font-mono">
          {" "}
          <Textarea
            id={id}
            size="sm"
            rows={3}
            spellCheck={false}
            placeholder="JSON value"
            value={text}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      ) : (
        <Input
          id={id}
          size="sm"
          type={param.kind === "string" ? "text" : "number"}
          step={param.kind === "integer" ? 1 : "any"}
          spellCheck={false}
          value={text}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {description}
    </div>
  );
}

function ToolOutput({ outcome }: { readonly outcome: ToolCallOutcome }) {
  const [view, setView] = useState<"text" | "json">("text");
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  if (!outcome.ok) {
    return (
      <p
        role="alert"
        className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-destructive"
      >
        {outcome.error}
      </p>
    );
  }
  const { result } = outcome;
  const output =
    view === "text" ? formatToolCallOutputAsText(result) : formatToolCallOutputAsJson(result);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge size="sm" variant={result.isError ? "error" : "success"}>
          {result.isError ? "Error" : "Success"}
        </Badge>
        <span className="text-muted-foreground">{Math.round(result.durationMs)} ms</span>
        <span className="flex-1" />
        <ToggleGroup
          aria-label="Output view"
          variant="segmented"
          value={[view]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "text" || value === "json") setView(value);
          }}
        >
          <Toggle value="text">Text</Toggle>
          <Toggle value="json">JSON</Toggle>
        </ToggleGroup>
        <Button size="xs" variant="ghost-muted" onClick={() => copyToClipboard(output, undefined)}>
          {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          {isCopied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/40 p-2.5 font-mono text-2xs text-foreground">
        {output}
      </pre>
    </div>
  );
}
