import {
  isFidePluginInputActive,
  type FidePluginEntry,
  type FidePluginInputSpec,
  type FidePluginInputValue,
  type FidePluginInputValues,
} from "@t3tools/contracts";

export type InputDraftValue = string | boolean;
export type InputDraft = Readonly<Record<string, InputDraftValue>>;

export type InputSpecs = Readonly<Record<string, FidePluginInputSpec>>;

export const pluginHasInputs = (plugin: FidePluginEntry): boolean =>
  plugin.definition.status === "ok" && Object.keys(plugin.definition.inputs).length > 0;

export function initialInstallDraft(
  specs: InputSpecs,
  templateInputs?: FidePluginInputValues,
): Record<string, InputDraftValue> {
  const draft: Record<string, InputDraftValue> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.sensitive === true) {
      draft[key] = "";
      continue;
    }
    const templated =
      templateInputs !== undefined && Object.hasOwn(templateInputs, key)
        ? templateInputs[key]
        : undefined;
    if (spec.type === "boolean") {
      draft[key] =
        typeof templated === "boolean"
          ? templated
          : typeof spec.default === "boolean"
            ? spec.default
            : false;
    } else if (templated !== undefined) {
      draft[key] = String(templated);
    } else if (spec.default !== undefined) {
      draft[key] = String(spec.default);
    } else {
      draft[key] = "";
    }
  }
  return draft;
}

export function initialConfigureDraft(
  specs: InputSpecs,
  entry: Pick<FidePluginEntry, "inputs">,
): Record<string, InputDraftValue> {
  const draft: Record<string, InputDraftValue> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.sensitive === true) {
      draft[key] = "";
      continue;
    }
    const current = Object.hasOwn(entry.inputs, key) ? entry.inputs[key] : spec.default;
    if (spec.type === "boolean") {
      draft[key] = typeof current === "boolean" ? current : false;
    } else {
      draft[key] = current === undefined ? "" : String(current);
    }
  }
  return draft;
}

export function isConfigureDraftDirty(
  specs: InputSpecs,
  draft: InputDraft,
  entry: Pick<FidePluginEntry, "inputs">,
  cleared: ReadonlySet<string>,
): boolean {
  if (cleared.size > 0) return true;
  const baseline = initialConfigureDraft(specs, entry);
  for (const key of Object.keys(specs)) {
    if (draft[key] !== baseline[key]) return true;
  }
  return false;
}

const parseFieldValue = (
  spec: FidePluginInputSpec,
  raw: InputDraftValue | undefined,
):
  | { readonly kind: "value"; readonly value: FidePluginInputValue }
  | { readonly kind: "empty" }
  | { readonly kind: "error"; readonly message: string } => {
  if (spec.type === "boolean") {
    return { kind: "value", value: raw === true };
  }
  const text = typeof raw === "string" ? raw : "";
  if (spec.type === "string") {
    if (text.length === 0) return { kind: "empty" };
    if (spec.options !== undefined && !spec.options.some((option) => option.value === text)) {
      return { kind: "error", message: "Choose one of the available options." };
    }
    return { kind: "value", value: text };
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) return { kind: "empty" };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return { kind: "error", message: "Enter a valid number." };
  if (spec.min !== undefined && parsed < spec.min) {
    return { kind: "error", message: `Must be at least ${spec.min}.` };
  }
  if (spec.max !== undefined && parsed > spec.max) {
    return { kind: "error", message: `Must be at most ${spec.max}.` };
  }
  return { kind: "value", value: parsed };
};

const draftValuesForConditions = (
  specs: InputSpecs,
  draft: InputDraft,
): Record<string, FidePluginInputValue | undefined> => {
  const values: Record<string, FidePluginInputValue | undefined> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (spec.sensitive === true || !Object.hasOwn(draft, key)) continue;
    const parsed = parseFieldValue(spec, draft[key]);
    // Leave empty values omitted so condition checks match server clearInputs/default behavior.
    if (parsed.kind === "value") values[key] = parsed.value;
  }
  return values;
};

/** Input keys currently active for `draft`, in manifest declaration order. */
export function visibleInputKeys(specs: InputSpecs, draft: InputDraft): readonly string[] {
  const values = draftValuesForConditions(specs, draft);
  return Object.keys(specs).filter((key) => isFidePluginInputActive(specs, values, key));
}

export interface HiddenSavedInput {
  readonly key: string;
  readonly title: string;
  readonly sensitive: boolean;
}

/**
 * Inputs that were active under `savedInputs` and became inactive under `draft` while still
 * holding a saved value or secret, so Save asks once whether to clear them (`clearInputs`) or keep
 * them on disk.
 */
export function hiddenSavedInputs(
  specs: InputSpecs,
  draft: InputDraft,
  savedInputs: FidePluginInputValues,
  redacted: ReadonlySet<string>,
): readonly HiddenSavedInput[] {
  const visible = new Set(visibleInputKeys(specs, draft));
  const hidden: HiddenSavedInput[] = [];
  for (const [key, spec] of Object.entries(specs)) {
    if (visible.has(key) || !isFidePluginInputActive(specs, savedInputs, key)) continue;
    const sensitive = spec.sensitive === true;
    const hasSaved = sensitive
      ? redacted.has(key)
      : Object.hasOwn(savedInputs, key) &&
        savedInputs[key] !== "" &&
        savedInputs[key] !== spec.default;
    if (hasSaved) hidden.push({ key, title: spec.title, sensitive });
  }
  return hidden;
}

export function buildInstallInputs(
  specs: InputSpecs,
  draft: InputDraft,
):
  | { readonly ok: true; readonly inputs: FidePluginInputValues }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> } {
  const visible = new Set(visibleInputKeys(specs, draft));
  const inputs: Record<string, FidePluginInputValue> = {};
  const errors: Record<string, string> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (!visible.has(key)) continue;
    const parsed = parseFieldValue(spec, draft[key]);
    if (parsed.kind === "error") {
      errors[key] = parsed.message;
    } else if (parsed.kind === "empty") {
      if (spec.required === true) errors[key] = `${spec.title} is required.`;
    } else {
      inputs[key] = parsed.value;
    }
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, inputs };
}

export function buildUpdateInputs(
  specs: InputSpecs,
  draft: InputDraft,
  redacted: ReadonlySet<string>,
  cleared: ReadonlySet<string>,
  options?: { readonly clearHiddenKeys?: readonly string[] },
):
  | {
      readonly ok: true;
      readonly inputs: FidePluginInputValues;
      readonly clearInputs: readonly string[];
    }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> } {
  const visible = new Set(visibleInputKeys(specs, draft));
  const clearHidden = new Set(options?.clearHiddenKeys ?? []);
  const inputs: Record<string, FidePluginInputValue> = {};
  const clearInputs: string[] = [];
  const errors: Record<string, string> = {};
  for (const [key, spec] of Object.entries(specs)) {
    if (!visible.has(key)) {
      if (clearHidden.has(key) || cleared.has(key)) clearInputs.push(key);
      continue;
    }
    const sensitive = spec.sensitive === true;
    const isCleared = cleared.has(key);
    if (isCleared) {
      if (spec.required === true) errors[key] = `${spec.title} is required.`;
      else clearInputs.push(key);
      continue;
    }
    const parsed = parseFieldValue(spec, draft[key]);
    if (parsed.kind === "error") {
      errors[key] = parsed.message;
    } else if (parsed.kind === "empty") {
      // The server keeps omitted inputs, so a blank secret field keeps the saved secret.
      if (sensitive && redacted.has(key)) continue;
      if (spec.required === true) errors[key] = `${spec.title} is required.`;
      // An emptied plain field returns to the manifest default (or no value).
      else if (!sensitive) clearInputs.push(key);
    } else {
      inputs[key] = parsed.value;
    }
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, inputs, clearInputs };
}

export function pickDeclaredInputs(
  specs: InputSpecs,
  values: FidePluginInputValues,
): FidePluginInputValues {
  const out: Record<string, FidePluginInputValue> = {};
  for (const key of Object.keys(specs)) {
    if (Object.hasOwn(values, key)) out[key] = values[key]!;
  }
  return out;
}

export function mergeInputSpecs(
  list: ReadonlyArray<InputSpecs>,
): Record<string, FidePluginInputSpec> {
  const merged: Record<string, FidePluginInputSpec> = {};
  for (const specs of list) {
    for (const [key, spec] of Object.entries(specs)) {
      if (!Object.hasOwn(merged, key)) merged[key] = spec;
    }
  }
  return merged;
}
