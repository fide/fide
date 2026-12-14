import type { EnvironmentId } from "@t3tools/contracts";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useId, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Radio, RadioGroup } from "~/components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";

import { FideSharedCredentialWarning } from "../FideAccessModeChoice";
import {
  visibleInputKeys,
  type InputDraft,
  type InputDraftValue,
  type InputSpecs,
} from "./pluginInputs";

export function PluginInputsFields(props: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly specs: InputSpecs;
  readonly draft: InputDraft;
  readonly errors: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  readonly mode: "install" | "configure";
  readonly redacted?: ReadonlySet<string>;
  readonly cleared?: ReadonlySet<string>;
  readonly onChange: (key: string, value: InputDraftValue) => void;
  readonly onToggleClear?: (key: string, clear: boolean) => void;
}) {
  const baseId = useId();
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const visible = visibleInputKeys(props.specs, props.draft);
  if (visible.length === 0) return null;

  const toggleReveal = (key: string) =>
    setRevealed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const hasSensitive = visible.some((key) => props.specs[key]?.sensitive === true);

  return (
    <div className="flex flex-col gap-3">
      {hasSensitive && props.environmentId ? (
        <FideSharedCredentialWarning environmentId={props.environmentId} />
      ) : null}
      {visible.map((key) => {
        const spec = props.specs[key]!;
        const fieldId = `${baseId}-${key}`;
        const sensitive = spec.sensitive === true;
        const isSaved =
          props.mode === "configure" && sensitive && props.redacted?.has(key) === true;
        const isCleared = props.mode === "configure" && props.cleared?.has(key) === true;
        const isRevealed = revealed.has(key);
        const error = props.errors[key];
        const raw = props.draft[key];
        const options = spec.type === "string" ? spec.options : undefined;
        const useRadioChoices =
          options !== undefined &&
          options.length > 0 &&
          (options.length <= 4 || options.some((option) => option.description !== undefined));

        return (
          <div key={key} className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Label id={`${fieldId}-label`} htmlFor={useRadioChoices ? undefined : fieldId}>
                  {spec.title}
                </Label>
                {spec.required === true ? (
                  <Badge size="sm" variant="outline">
                    Required
                  </Badge>
                ) : null}
                {sensitive ? (
                  <Badge size="sm" variant="outline">
                    Secret
                  </Badge>
                ) : null}
                {isSaved && !isCleared ? (
                  <Badge size="sm" variant="success">
                    Saved
                  </Badge>
                ) : null}
                {isCleared ? (
                  <Badge size="sm" variant="warning">
                    Will clear
                  </Badge>
                ) : null}
              </div>
              {isSaved && spec.required !== true && props.onToggleClear !== undefined ? (
                <button
                  type="button"
                  disabled={props.disabled}
                  className="cursor-pointer text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => props.onToggleClear?.(key, !isCleared)}
                >
                  {isCleared ? "Keep saved" : "Clear secret"}
                </button>
              ) : null}
            </div>

            {spec.description ? (
              <p className="text-xs text-muted-foreground">{spec.description}</p>
            ) : null}

            {spec.type === "boolean" ? (
              <div className="flex items-center gap-2 pt-0.5">
                <Switch
                  id={fieldId}
                  checked={raw === true}
                  disabled={props.disabled}
                  onCheckedChange={(checked) => props.onChange(key, checked)}
                />
                <span className="text-xs text-muted-foreground">
                  {raw === true ? "Enabled" : "Disabled"}
                </span>
              </div>
            ) : spec.type === "number" ? (
              <Input
                id={fieldId}
                type="number"
                min={spec.min}
                max={spec.max}
                autoComplete="off"
                placeholder={spec.default !== undefined ? String(spec.default) : undefined}
                value={typeof raw === "string" ? raw : ""}
                disabled={props.disabled}
                onChange={(event) => props.onChange(key, event.currentTarget.value)}
              />
            ) : sensitive ? (
              <div className="flex items-center gap-1.5">
                <Input
                  id={fieldId}
                  type={isRevealed ? "text" : "password"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    isSaved && !isCleared
                      ? "Saved. Leave blank to keep."
                      : isCleared
                        ? "Will be cleared on save"
                        : undefined
                  }
                  value={isCleared ? "" : typeof raw === "string" ? raw : ""}
                  disabled={props.disabled || isCleared}
                  onChange={(event) => props.onChange(key, event.currentTarget.value)}
                />
                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  disabled={props.disabled || isCleared}
                  aria-label={isRevealed ? `Hide ${spec.title}` : `Show ${spec.title}`}
                  onClick={() => toggleReveal(key)}
                >
                  {isRevealed ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                </Button>
              </div>
            ) : useRadioChoices ? (
              <RadioGroup
                aria-labelledby={`${fieldId}-label`}
                value={typeof raw === "string" ? raw : ""}
                disabled={props.disabled}
                onValueChange={(next) => {
                  if (typeof next === "string") props.onChange(key, next);
                }}
              >
                {options.map((option) => {
                  const selected = raw === option.value;
                  return (
                    <label
                      key={option.value}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
                        selected
                          ? "border-ring/60 bg-accent/40"
                          : "border-border/70 bg-background hover:bg-muted/40",
                        props.disabled && "cursor-not-allowed opacity-60",
                      )}
                    >
                      <Radio value={option.value} className="mt-0.5" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-foreground">{option.label}</span>
                        {option.description ? (
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {option.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </RadioGroup>
            ) : options !== undefined && options.length > 0 ? (
              <Select
                value={typeof raw === "string" && raw !== "" ? raw : null}
                disabled={props.disabled}
                onValueChange={(next) => {
                  if (typeof next === "string") props.onChange(key, next);
                }}
              >
                <SelectTrigger id={fieldId} aria-label={spec.title}>
                  <SelectValue placeholder={`Select ${spec.title.toLowerCase()}…`} />
                </SelectTrigger>
                <SelectPopup>
                  {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <Input
                id={fieldId}
                type="text"
                autoComplete="off"
                placeholder={spec.default !== undefined ? String(spec.default) : undefined}
                value={typeof raw === "string" ? raw : ""}
                disabled={props.disabled}
                onChange={(event) => props.onChange(key, event.currentTarget.value)}
              />
            )}

            {error !== undefined ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
