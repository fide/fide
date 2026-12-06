import { useMutation } from "convex/react";
import { useFideQuery } from "@fide-work/auth/react";
import { useState, type FormEvent } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { cloudApi, cloudErrorMessage, type CloudAutoPauseMode } from "./convexApi";

const PAUSE_MODE_LABELS: Record<CloudAutoPauseMode, string> = {
  idle: "When idle",
  fixed: "Force pause",
};

/** The workspace's default pause rule for new sandboxes, editable by owners and readable by members. */
export function FidePauseDefaultRow({
  workspacePublicId,
  readOnly = false,
}: {
  readonly workspacePublicId: string;
  readonly readOnly?: boolean;
}) {
  const defaults = useFideQuery(cloudApi.environments.defaults, { workspacePublicId });
  const setDefault = useMutation(cloudApi.environments.setDefault);
  const [modeDraft, setModeDraft] = useState<CloudAutoPauseMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const savedMinutes = defaults?.minutes;
  const savedMode = defaults?.mode ?? "idle";
  const selectedMode = modeDraft ?? savedMode;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = Number(new FormData(event.currentTarget).get("minutes"));
    setBusy(true);
    setError(null);
    try {
      await setDefault({ workspacePublicId, minutes: value, mode: selectedMode });
      setModeDraft(null);
    } catch (cause) {
      setError(cloudErrorMessage(cause, "Could not save the default. Check your connection."));
    }
    setBusy(false);
  }
  if (readOnly) {
    return (
      <SettingsRow
        title="Pause sandboxes after"
        description="Default pause rule for new sandboxes, unless a sandbox sets its own. Ask a workspace owner to change it."
        control={
          <span className="text-sm tabular-nums text-muted-foreground">
            {defaults === undefined
              ? "Loading…"
              : `${defaults.minutes} min · ${defaults.mode === "fixed" ? "force pause" : "when idle"}`}
          </span>
        }
      />
    );
  }
  return (
    <SettingsRow
      title="Pause sandboxes after"
      description='Default pause rule for new sandboxes. "When idle" extends while an agent is working; "Force pause" stops at the limit even if busy. Use 1 to 1,440 minutes.'
      status={
        error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null
      }
      control={
        <form
          // Remount so the field shows the saved value, including one saved from another client.
          key={defaults ? `${defaults.minutes}:${defaults.mode}` : "loading"}
          onSubmit={(event) => void submit(event)}
          aria-busy={busy}
          className="flex w-full flex-wrap items-center gap-2 @min-[32rem]/settings-row:w-auto"
        >
          <InputGroup className="@min-[32rem]/settings-row:w-28">
            <InputGroupInput
              name="minutes"
              type="number"
              aria-label="Pause after, in minutes"
              min={1}
              max={1440}
              step={1}
              required
              defaultValue={savedMinutes}
              placeholder={defaults === undefined ? "Loading…" : undefined}
              disabled={busy || defaults === undefined}
            />
            <InputGroupAddon align="inline-end">min</InputGroupAddon>
          </InputGroup>
          <Select
            value={selectedMode}
            onValueChange={(value) => {
              if (value === "idle" || value === "fixed") {
                setModeDraft(value);
                setError(null);
              }
            }}
            disabled={busy || defaults === undefined}
          >
            <SelectTrigger aria-label="Pause mode" className="w-36">
              <SelectValue>{PAUSE_MODE_LABELS[selectedMode]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="idle">{PAUSE_MODE_LABELS.idle}</SelectItem>
              <SelectItem value="fixed">{PAUSE_MODE_LABELS.fixed}</SelectItem>
            </SelectPopup>
          </Select>
          <Button type="submit" variant="outline" disabled={busy || defaults === undefined}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </form>
      }
    />
  );
}
