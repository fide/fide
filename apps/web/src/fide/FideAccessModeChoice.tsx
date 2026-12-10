import { Radio as RadioPrimitive } from "@base-ui/react/radio";

import { RadioGroup } from "~/components/ui/radio-group";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import type { AccessMode } from "./convexApi";

export const ACCESS_MODE_LABELS: Record<AccessMode, string> = {
  personal: "Personal",
  shared: "Shared",
};

const ACCESS_MODES: ReadonlyArray<AccessMode> = ["personal", "shared"];

function isAccessMode(value: unknown): value is AccessMode {
  return value === "personal" || value === "shared";
}

/** Personal / Shared as two cards, for choosing who can use an environment before it exists. */
export function FideAccessModeCards({
  labelId,
  value,
  disabled,
  descriptions,
  sharedUnavailableReason,
  onChange,
}: {
  readonly labelId: string;
  readonly value: AccessMode;
  readonly disabled: boolean;
  readonly descriptions: Record<AccessMode, string>;
  /** Shown in place of the Shared description, which is then not selectable. */
  readonly sharedUnavailableReason: string | null;
  readonly onChange: (mode: AccessMode) => void;
}) {
  return (
    <RadioGroup
      aria-labelledby={labelId}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (isAccessMode(next)) onChange(next);
      }}
    >
      {ACCESS_MODES.map((mode) => {
        const unavailable = mode === "shared" && sharedUnavailableReason !== null;
        return (
          <RadioPrimitive.Root
            key={mode}
            value={mode}
            disabled={unavailable}
            className={cn(
              "flex cursor-pointer flex-col items-start rounded-lg border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow]",
              "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              "data-disabled:cursor-not-allowed data-disabled:opacity-64",
              mode === value
                ? "border-primary bg-background ring-2 ring-inset ring-primary/25"
                : "border-border bg-background hover:bg-muted/50",
            )}
          >
            <span className="text-sm font-medium text-foreground">{ACCESS_MODE_LABELS[mode]}</span>
            <span className="text-xs text-muted-foreground">
              {unavailable ? sharedUnavailableReason : descriptions[mode]}
            </span>
          </RadioPrimitive.Root>
        );
      })}
    </RadioGroup>
  );
}

/** Personal / Shared as a compact segmented control, for switching an existing environment. */
export function FideAccessModeToggle({
  value,
  disabled,
  sharedDisabled,
  onChange,
}: {
  readonly value: AccessMode;
  readonly disabled: boolean;
  readonly sharedDisabled: boolean;
  readonly onChange: (mode: AccessMode) => void;
}) {
  return (
    <ToggleGroup
      aria-label="Who can access this environment"
      variant="segmented"
      value={[value]}
      disabled={disabled}
      onValueChange={(next) => {
        const mode = next[0];
        if (isAccessMode(mode) && mode !== value) onChange(mode);
      }}
    >
      {ACCESS_MODES.map((mode) => (
        <Toggle
          key={mode}
          value={mode}
          disabled={mode === "shared" && sharedDisabled && value !== "shared"}
        >
          {ACCESS_MODE_LABELS[mode]}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

const SHARED_PROVIDER_NOTES = {
  machine:
    "Teammates can only run direct turns with a Console API key, Amazon Bedrock, or Google Vertex configured directly inside this machine (never stored by Fide). As the machine owner, you can still use your own OAuth login; teammates can use commercial providers, suggest a message, or hand off the thread to their own environment.",
  sandbox:
    "As the sandbox creator, you can use your own provider sign-in. Teammates can only run direct turns with a Console API key, Amazon Bedrock, or Google Vertex configured directly inside the sandbox (never stored by Fide); otherwise they can suggest a message for you to send, or hand off the thread to their own environment.",
} as const;

/** What teammates can run on a Shared environment, shown while Shared is chosen. */
export function FideSharedProviderNote({ subject }: { readonly subject: "machine" | "sandbox" }) {
  return (
    <p
      role="note"
      className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
    >
      {SHARED_PROVIDER_NOTES[subject]}
    </p>
  );
}
