// Adapted from Executor’s dashboard. See ../LICENSE.
import { Exit, Schema } from "effect";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Tabs } from "@base-ui/react/tabs";
import { Textarea } from "~/components/ui/textarea";
import { gatewayClient } from "../../gatewayClient";
import { formatGatewayErrorSummary } from "../../gatewayApps.logic";
import { AppRead, type AppRef } from "../AppRead";
import type { toolDefinition } from "../appSchemas";
import type { ToolAnswer } from "./contracts";
import { ApprovalForm } from "./browser-approval";
type Json = Schema.Json;
type Tool = typeof toolDefinition.Type;
import { Code, CopyButton } from "./code";
import { isSchema, type JsonSchema } from "./json-schema";

import {
  isRenderableObjectSchema,
  missingRequiredFields,
  resolveSchema,
  ToolInputForm,
} from "./tool-input-form";
const isJson = Schema.is(Schema.Json);
const decodeJson = Schema.decodeUnknownExit(Schema.fromJsonString(Schema.Json));

const skeleton = (schema: unknown, root: JsonSchema, depth = 0): Json => {
  if (!isSchema(schema) || depth > 4) return null;
  const resolved = resolveSchema(schema, root);
  if (isJson(resolved.default)) return resolved.default;
  if (isJson(resolved.const)) return resolved.const;
  if (Array.isArray(resolved.enum) && isJson(resolved.enum[0])) return resolved.enum[0];
  const variants = Array.isArray(resolved.anyOf) ? resolved.anyOf : resolved.oneOf;
  if (Array.isArray(variants) && variants.length > 0 && !isSchema(resolved.properties))
    return skeleton(variants[0], root, depth + 1);
  const type = Array.isArray(resolved.type)
    ? resolved.type.find((candidate) => candidate !== "null")
    : (resolved.type ?? (isSchema(resolved.properties) ? "object" : undefined));
  switch (type) {
    case "object": {
      const properties = isSchema(resolved.properties) ? resolved.properties : {};
      const required = Array.isArray(resolved.required) ? resolved.required : [];
      return Object.fromEntries(
        required
          .filter((name): name is string => typeof name === "string")
          .map((name) => [name, skeleton(properties[name], root, depth + 1)]),
      );
    }
    case "array":
      return [];
    case "string":
      return "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    default:
      return null;
  }
};

type Draft =
  | { readonly mode: "form"; readonly value: Json }
  | { readonly mode: "json"; readonly text: string };

const initialDraft = (tool: Tool | undefined): Draft => {
  const schema = tool?.inputSchema;
  const root = isSchema(schema) ? schema : {};
  const seeded = tool === undefined ? {} : skeleton(schema, root);
  const value = isSchema(seeded) ? seeded : {};
  return isRenderableObjectSchema(schema)
    ? { mode: "form", value }
    : { mode: "json", text: JSON.stringify(value, null, 2) };
};

function CallReference({ reference }: { readonly reference: string }) {
  return (
    <section
      aria-label="Call reference"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-xs text-muted-foreground"
    >
      <span>This call's reference in the activity log</span>
      <span className="flex min-w-0 items-center gap-1">
        <code className="font-mono text-foreground wrap-anywhere">{reference}</code>
        <CopyButton code={reference} label="Copy call reference" text="" />
      </span>
    </section>
  );
}

function ToolRunReview({
  workspace,
  app,
  id,
  answer,
  setAnswer,
}: AppRef & {
  id: string;
  answer: ToolAnswer | undefined;
  setAnswer: (answer: ToolAnswer) => void;
}) {
  if (!answer)
    return (
      <AppRead load={(signal) => gatewayClient.toolApproval(workspace, app, id, signal)}>
        {(view) => {
          if (view.status !== "pending")
            return (
              <div>
                This request is {view.status}.{" "}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setAnswer({ status: "unavailable" })}
                >
                  Dismiss
                </Button>
              </div>
            );
          if (view.request.requestId !== id)
            return <p role="alert">The approval did not match this call.</p>;
          return (
            <ApprovalForm
              workspace={workspace}
              app={app}
              request={view.request}
              appName={view.appName}
              onAnswer={setAnswer}
            />
          );
        }}
      </AppRead>
    );
  const result = answer.status === "answered" ? answer.result : undefined;
  return (
    <>
      {answer.reference && <CallReference reference={answer.reference} />}
      {result?.status === "completed" ? (
        <section aria-label="Tool result">
          {result.toolError && <p role="alert">The tool reported an error.</p>}
          <Code code={JSON.stringify(result.value, null, 2)} copyLabel="Copy result" />
        </section>
      ) : (
        <p role="status">
          {!result
            ? "This request is no longer available."
            : result.status === "failed"
              ? result.reason === "context-changed"
                ? "The app or accounts changed. Review the call again."
                : result.reason === "expired"
                  ? "The request expired."
                  : result.context === "unconfirmed"
                    ? "Could not confirm the app or accounts. The call was not resumed."
                    : "The call failed. Check for changes before running it again."
              : result.status === "already-consumed"
                ? "This request was already answered."
                : result.status === "denied"
                  ? "Request declined."
                  : "Request cancelled."}
        </p>
      )}
    </>
  );
}

export function ToolRunner({
  workspace,
  app,
  tool,
  version,
  kind,
  accounts,
}: AppRef & {
  tool: Tool;
  version: string;
  kind: "query" | "mutation";
  accounts: readonly string[];
}) {
  const [draft, setDraft] = useState<Draft>();
  const [pending, setPending] = useState(false);
  const [checked, setChecked] = useState(false);
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  const [output, setOutput] = useState<string>();
  const [reference, setReference] = useState<string>();
  const [review, setReview] = useState<string>();
  const [answer, setAnswer] = useState<ToolAnswer>();
  const locked = pending || (review !== undefined && !answer);
  const [error, setError] = useState<string>();
  const onInvalidChange = useStableCallback((path: string, broken: boolean) =>
    setInvalid((paths) => {
      if (paths.has(path) === broken) return paths;
      const next = new Set(paths);
      if (broken) next.add(path);
      else next.delete(path);
      return next;
    }),
  );

  const inputSchema = tool.inputSchema;
  const renderable = isRenderableObjectSchema(inputSchema);
  const current = draft ?? initialDraft(tool);
  const missing =
    checked && current.mode === "form" ? missingRequiredFields(inputSchema, current.value) : [];
  const blocked = checked && current.mode === "form" && invalid.size > 0;
  const switchTo = (mode: string) => {
    if (current.mode === "form" && mode === "json") {
      if (invalid.size > 0) return setChecked(true);
      setError(undefined);
      setChecked(false);
      setDraft({ mode: "json", text: JSON.stringify(current.value, null, 2) });
    }
    if (current.mode === "json" && mode === "form") {
      const parsed = decodeJson(current.text);
      if (Exit.isFailure(parsed)) return setError("json");
      if (!isSchema(parsed.value)) return setError("object");
      setError(undefined);
      setDraft({ mode: "form", value: parsed.value });
    }
  };
  const editor = (
    <Textarea
      aria-label="Input"
      className="min-h-40"
      value={current.mode === "json" ? current.text : ""}
      onChange={(event) => setDraft({ mode: "json", text: event.target.value })}
      spellCheck={false}
      disabled={locked}
    />
  );
  return (
    <div
      data-product-private
      className="flex flex-col gap-4 mt-6 min-w-0 [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere [&_pre]:text-2xs [&_pre]:bg-muted [&_pre]:p-3 [&_pre]:rounded-md"
    >
      <form
        noValidate
        onSubmit={async (event) => {
          event.preventDefault();
          if (locked) return;
          setError(undefined);
          let input: Json;
          if (current.mode === "form") {
            setChecked(true);
            if (invalid.size > 0 || missingRequiredFields(inputSchema, current.value).length > 0)
              return;
            input = current.value;
          } else {
            const parsed = decodeJson(current.text);
            if (Exit.isFailure(parsed)) {
              setError("json");
              return;
            }
            input = parsed.value;
          }
          setPending(true);
          setOutput(undefined);
          setReview(undefined);
          setAnswer(undefined);
          setReference(undefined);

          const result = await gatewayClient.runTool(workspace, app, {
            tool: tool.name,
            version,
            kind,
            input,
          });
          setPending(false);
          if (!result.ok)
            setError(
              formatGatewayErrorSummary(result.error) +
                " Check whether the tool ran before trying again.",
            );
          else if (result.data.status === "approval-required") setReview(result.data.requestId);
          else {
            setOutput(JSON.stringify(result.data.value, null, 2));
            setReference(result.data.reference);
          }
        }}
      >
        <Tabs.Root value={current.mode} onValueChange={switchTo} className="flex flex-col gap-2">
          <div className="flex min-h-7 items-end justify-between gap-3">
            <h3 className="text-sm font-medium">Input</h3>
            {renderable && (
              <Tabs.List
                aria-label="Input format"
                className="flex h-7 shrink-0 rounded-md bg-muted p-0.5"
              >
                <Tabs.Tab
                  value="form"
                  className="cursor-pointer rounded px-2.5 text-xs data-active:bg-background data-active:shadow-sm"
                  disabled={locked}
                >
                  Form
                </Tabs.Tab>
                <Tabs.Tab
                  value="json"
                  className="cursor-pointer rounded px-2.5 text-xs data-active:bg-background data-active:shadow-sm"
                  disabled={locked}
                >
                  JSON
                </Tabs.Tab>
              </Tabs.List>
            )}
          </div>
          {accounts !== undefined && accounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground wrap-anywhere">
              Running as
              <span className="font-medium text-foreground">{accounts.join(", ")}</span>
            </div>
          )}
          <Tabs.Panel value="form">
            {current.mode === "form" && (
              <ToolInputForm
                schema={inputSchema}
                value={current.value}
                onChange={(value) => setDraft({ mode: "form", value })}
                missing={missing}
                disabled={locked}
                onInvalidChange={onInvalidChange}
              />
            )}
          </Tabs.Panel>
          <Tabs.Panel value="json">{editor}</Tabs.Panel>
        </Tabs.Root>
        <Button type="submit" className="mt-3" disabled={locked}>
          {pending ? "Running…" : "Run tool"}
        </Button>
      </form>
      {blocked ? (
        <p role="alert" className="text-destructive text-sm">
          Fix the {invalid.size === 1 ? "field" : "fields"} marked invalid.
        </p>
      ) : missing.length > 0 ? (
        <p role="alert" className="text-destructive text-sm">
          Fill in the required {missing.length === 1 ? "field" : "fields"}.
        </p>
      ) : error === "json" ? (
        <p role="alert" className="text-destructive text-sm">
          Enter valid JSON.
        </p>
      ) : error === "object" ? (
        <p role="alert" className="text-destructive text-sm">
          Enter a JSON object to use the form.
        </p>
      ) : error !== undefined ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {reference !== undefined && <CallReference reference={reference} />}
      {review !== undefined && (
        <ToolRunReview
          key={review}
          id={review}
          answer={answer}
          setAnswer={setAnswer}
          workspace={workspace}
          app={app}
        />
      )}
      {output !== undefined && (
        <section aria-label="Tool result">
          <Code code={output} copyLabel="Copy result" />
        </section>
      )}
    </div>
  );
}
