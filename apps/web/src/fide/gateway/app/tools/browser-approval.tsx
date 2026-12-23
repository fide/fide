// Adapted from Executor’s dashboard. See ../LICENSE.
import { Match } from "effect";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Code } from "./code";
import { gatewayClient } from "../../gatewayClient";
import { formatGatewayErrorSummary } from "../../gatewayApps.logic";
import type { AppRef } from "../AppRead";
import type { PendingInteraction, ElicitationResponse, ToolAnswer } from "./contracts";
type Field = PendingInteraction["elicitation"]["requestedSchema"]["properties"][string];
type Value = string | readonly string[] | undefined;
const defaults = (request: PendingInteraction) =>
  Object.fromEntries(
    Object.entries(request.elicitation.requestedSchema.properties).map(
      ([key, field]): [string, Value] => [
        key,
        field.default === undefined
          ? undefined
          : field.type === "array"
            ? field.default
            : String(field.default),
      ],
    ),
  );

export function ApprovalForm({
  workspace,
  app,
  request,
  appName,
  onAnswer,
}: AppRef & {
  request: PendingInteraction;
  appName: string | undefined;
  onAnswer: (answer: ToolAnswer) => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [values, setValues] = useState(() => defaults(request));
  const [persist, setPersist] = useState("");
  const schema = request.elicitation.requestedSchema;
  const offered = request.elicitation._meta?.persist;
  const scopes = Array.isArray(offered)
    ? offered.filter((value): value is string => typeof value === "string")
    : [];
  const decide = async (action: ElicitationResponse["action"]) => {
    setError(undefined);
    const content = new Map<string, string | number | boolean | readonly string[]>();
    if (action === "accept")
      for (const [name, field] of Object.entries(schema.properties)) {
        const value = values[name];
        if (value === undefined) {
          if (schema.required?.includes(name)) {
            if (field.type === "string" && !("enum" in field) && !("oneOf" in field))
              content.set(name, "");
            else if (field.type === "array") content.set(name, []);
          }
          continue;
        }
        if (field.type === "array") {
          if (typeof value !== "string") content.set(name, value);
        } else if (typeof value === "string") {
          if (field.type === "boolean") {
            if (value !== "") content.set(name, value === "true");
          } else if (field.type === "number" || field.type === "integer") {
            if (value !== "" && Number.isFinite(Number(value))) content.set(name, Number(value));
          } else content.set(name, value);
        }
      }
    const response: ElicitationResponse =
      action === "accept"
        ? {
            action,
            content: Object.fromEntries(content),
            ...(persist === "" ? {} : { _meta: { persist } }),
          }
        : { action };

    setSending(true);
    const result = await gatewayClient.answerToolApproval(
      workspace,
      app,
      request.requestId,
      response,
    );
    setSending(false);
    if (result.ok) onAnswer(result.data);
    else
      setError(
        formatGatewayErrorSummary(result.error) +
          " Check whether the tool ran before trying again.",
      );
  };
  const tool = request.status === "approval-required" ? request.invocation.tool : request.tool.tool;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void decide("accept");
      }}
      className="space-y-6"
    >
      <header>
        <p className="mb-2 text-sm text-muted-foreground">
          {appName === undefined ? tool : `${appName} · ${tool}`}
        </p>
        <h1 className="text-xl font-semibold tracking-tight leading-snug">
          {request.status === "approval-required" ? "Review tool request" : "Input requested"}
        </h1>
      </header>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-4 font-sans text-sm">
        {request.status === "approval-required"
          ? `Approve ${tool}?\n\nArguments:\n${JSON.stringify(request.invocation.input, null, 2)}`
          : request.elicitation.message}
      </pre>
      {Object.entries(schema.properties).map(([name, field]) => (
        <label key={name} className="block space-y-2 text-sm font-medium">
          <span>
            {field.title ?? name}
            {schema.required?.includes(name) ? " *" : ""}
          </span>
          <FormField
            name={name}
            field={field}
            value={values[name]}
            required={schema.required?.includes(name) === true}
            disabled={sending}
            change={(value) => setValues({ ...values, [name]: value })}
          />
          {field.description && (
            <span className="block text-xs font-normal text-muted-foreground">
              {field.description}
            </span>
          )}
        </label>
      ))}
      {request.elicitation._meta !== undefined &&
        Object.keys(request.elicitation._meta).length > 0 && (
          <details className="text-sm" open>
            <summary className="cursor-pointer font-medium">Approval terms and details</summary>
            <div className="mt-2 max-h-64 overflow-auto rounded-lg [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere">
              <Code code={JSON.stringify(request.elicitation._meta, null, 2)} />
            </div>
          </details>
        )}
      {scopes.length > 0 && (
        <label className="block space-y-2 text-sm font-medium">
          <span>Remember this approval</span>
          <select
            className="h-10 w-full rounded-md border bg-background px-3 font-normal"
            value={persist}
            disabled={sending}
            onChange={(event) => setPersist(event.target.value)}
          >
            <option value="">Just this once</option>
            {scopes.map((scope) => (
              <option key={scope} value={scope}>
                {scope === "session" ? "For this session" : scope === "always" ? "Always" : scope}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2 border-t pt-5">
        <Button type="submit" disabled={sending}>
          {request.status === "approval-required" ? "Approve" : "Submit"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={sending}
          onClick={() => void decide("decline")}
        >
          Decline
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={sending}
          onClick={() => void decide("cancel")}
        >
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Expires at {new Date(request.expiresAt).toLocaleString()}.
      </p>
    </form>
  );
}
function FormField({
  name,
  field,
  value,
  required,
  disabled,
  change,
}: {
  name: string;
  field: Field;
  value: Value;
  required: boolean;
  disabled: boolean;
  change: (value: Value) => void;
}) {
  const selectClass = "min-h-10 w-full rounded-md border bg-background px-3 py-2 font-normal";
  return Match.value(field).pipe(
    Match.when({ type: "array" }, (field) => {
      const choices =
        "enum" in field.items
          ? field.items.enum.map((value) => ({ value, label: value }))
          : field.items.anyOf.map((option) => ({ value: option.const, label: option.title }));
      return (
        <select
          aria-label={field.title ?? name}
          className={selectClass}
          multiple
          value={value === undefined || typeof value === "string" ? [] : [...value]}
          disabled={disabled}
          required={required && (field.minItems ?? 0) > 0}
          onChange={(event) =>
            change(Array.from(event.target.selectedOptions, (option) => option.value))
          }
        >
          {choices.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      );
    }),
    Match.when({ type: "boolean" }, () => (
      <select
        aria-label={field.title ?? name}
        className={selectClass}
        value={typeof value === "string" ? value : ""}
        disabled={disabled}
        required={required}
        onChange={(event) => change(event.target.value === "" ? undefined : event.target.value)}
      >
        <option value="">Choose a value</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    )),
    Match.whenOr({ type: "number" }, { type: "integer" }, (field) => (
      <Input
        aria-label={field.title ?? name}
        type="number"
        value={typeof value === "string" ? value : ""}
        min={field.minimum}
        max={field.maximum}
        step={field.type === "integer" ? 1 : "any"}
        required={required}
        disabled={disabled}
        onChange={(event) => change(event.target.value === "" ? undefined : event.target.value)}
      />
    )),
    Match.when({ type: "string" }, (field) => {
      const choices =
        "enum" in field
          ? field.enum.map((value, index) => ({
              value,
              label: "enumNames" in field ? (field.enumNames?.[index] ?? value) : value,
            }))
          : "oneOf" in field
            ? field.oneOf.map((option) => ({ value: option.const, label: option.title }))
            : undefined;
      if (choices !== undefined)
        return (
          <select
            aria-label={field.title ?? name}
            className={selectClass}
            value={
              value === undefined
                ? ""
                : String(choices.findIndex((option) => option.value === value))
            }
            disabled={disabled}
            required={required}
            onChange={(event) =>
              change(
                event.target.value === "" ? undefined : choices[Number(event.target.value)]?.value,
              )
            }
          >
            <option value="">Choose a value</option>
            {choices.map(({ label, value: choice }, index) => (
              <option key={choice} value={String(index)}>
                {label}
              </option>
            ))}
          </select>
        );
      const format = "format" in field ? field.format : undefined;
      return (
        <Input
          aria-label={field.title ?? name}
          type={
            format === "email"
              ? "email"
              : format === "uri"
                ? "url"
                : format === "date"
                  ? "date"
                  : "text"
          }
          value={typeof value === "string" ? value : ""}
          minLength={"minLength" in field ? field.minLength : undefined}
          maxLength={"maxLength" in field ? field.maxLength : undefined}
          required={
            required &&
            (format !== undefined || ("minLength" in field && (field.minLength ?? 0) > 0))
          }
          disabled={disabled}
          onChange={(event) => change(event.target.value === "" ? undefined : event.target.value)}
        />
      );
    }),
    Match.exhaustive,
  );
}
