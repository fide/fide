import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import type { EnvironmentId } from "@t3tools/contracts";

import { RadioGroup } from "~/components/ui/radio-group";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import type { AccessMode } from "./convexApi";
import { useFideProviderEligibility } from "./useFideProviderEligibility";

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

export const SHARED_MCP_WARNING =
  "Teammates with access to a Shared environment can use its authenticated MCP servers and tools.";

const SHARED_PROVIDER_NOTES = {
  machine:
    "Every current and future workspace member can connect to a Shared machine, and unrestricted agents can reach files and saved credentials available to its OS user. Use team credentials here and keep private accounts on Personal environments. Teammates can only run direct turns with a Console API key, Amazon Bedrock, or Google Vertex configured on this machine; as the owner you can still use your own OAuth login.",
  sandbox:
    "Every current and future workspace member can connect to a Shared sandbox, and unrestricted agents can reach files and saved credentials available to its OS user. Use team credentials here and keep private accounts on Personal environments. As the creator you can use your own provider sign-in; teammates need a Console API key, Amazon Bedrock, or Google Vertex, or can suggest a message or hand off the thread.",
} as const;

/** Warning shown before saving credentials or signing in to external services on a Shared environment. */
export function FideSharedCredentialWarning({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const eligibility = useFideProviderEligibility(environmentId);
  if (eligibility.status !== "loaded" || eligibility.result.accessScope !== "shared") {
    return null;
  }
  return (
    <p
      role="note"
      className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
    >
      This environment is Shared with your workspace. Credentials saved here may be reachable by
      anyone with unrestricted shell access on this environment. Prefer a team account and keep
      private credentials on a Personal environment.
    </p>
  );
}

/** What teammates can run on a Shared environment, shown while Shared is chosen. */
export function FideSharedProviderNote({ subject }: { readonly subject: "machine" | "sandbox" }) {
  return (
    <div
      role="note"
      className="space-y-1.5 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
    >
      <p>{SHARED_PROVIDER_NOTES[subject]}</p>
      <p>{SHARED_MCP_WARNING}</p>
    </div>
  );
}
