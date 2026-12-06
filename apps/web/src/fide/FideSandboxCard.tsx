import { PencilIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { Button, InlineButton } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import type { CloudAutoPauseMode } from "./convexApi";

const PAUSE_MODE_LABELS: Record<CloudAutoPauseMode, string> = {
  idle: "When idle",
  fixed: "Force pause",
};

export function FideSandboxCard({
  editingHeader,
  title,
  badges,
  subtitle,
  actions,
  children,
}: {
  readonly editingHeader?: ReactNode;
  readonly title: ReactNode;
  readonly badges?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      {editingHeader ? (
        editingHeader
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {title}
              {badges}
            </div>
            {subtitle ? <p className="text-xs text-muted-foreground">{subtitle}</p> : null}
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
        </div>
      )}
      {children}
    </div>
  );
}

export function FideSandboxNameForm({
  defaultValue,
  busy,
  onCancel,
  onSubmit,
}: {
  readonly defaultValue: string;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (name: string) => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = String(new FormData(event.currentTarget).get("name")).trim();
    if (trimmed) onSubmit(trimmed);
  }

  return (
    <form onSubmit={submit} aria-busy={busy} className="flex flex-wrap items-center gap-2">
      <Input
        name="name"
        aria-label="Sandbox name"
        size="sm"
        defaultValue={defaultValue}
        maxLength={80}
        required
        disabled={busy}
        autoFocus
        className="min-w-0 flex-1"
      />
      <Button type="submit" size="sm" disabled={busy}>
        {busy ? "Saving…" : "Save"}
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

export function FideSandboxPauseAfterRow({
  minutes,
  mode = "idle",
  editing,
  busy,
  canEdit,
  editHint,
  onEdit,
  onCancel,
  onSubmit,
}: {
  readonly minutes: number | undefined;
  readonly mode?: CloudAutoPauseMode;
  readonly editing: boolean;
  readonly busy: boolean;
  readonly canEdit: boolean;
  readonly editHint?: string;
  readonly onEdit: () => void;
  readonly onCancel: () => void;
  readonly onSubmit: (minutes: number, mode: CloudAutoPauseMode) => void;
}) {
  const [selectedMode, setSelectedMode] = useState<CloudAutoPauseMode>(mode);

  function startEditing() {
    setSelectedMode(mode);
    onEdit();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = Number(new FormData(event.currentTarget).get("minutes"));
    if (Number.isInteger(value) && value >= 1 && value <= 1440) {
      onSubmit(value, selectedMode);
    }
  }

  return (
    <>
      <dt className="text-muted-foreground">Pause after</dt>
      <dd>
        {editing ? (
          <div className="space-y-1.5">
            <form onSubmit={submit} aria-busy={busy} className="flex flex-wrap items-center gap-2">
              <InputGroup className="w-28">
                <InputGroupInput
                  name="minutes"
                  type="number"
                  size="sm"
                  aria-label="Pause after, in minutes"
                  min={1}
                  max={1440}
                  step={1}
                  required
                  defaultValue={minutes}
                  disabled={busy}
                  autoFocus
                />
                <InputGroupAddon align="inline-end">min</InputGroupAddon>
              </InputGroup>
              <Select
                value={selectedMode}
                onValueChange={(value) => {
                  if (value === "idle" || value === "fixed") {
                    setSelectedMode(value);
                  }
                }}
                disabled={busy}
              >
                <SelectTrigger aria-label="Pause mode" size="sm" className="w-32">
                  <SelectValue>{PAUSE_MODE_LABELS[selectedMode]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="idle">{PAUSE_MODE_LABELS.idle}</SelectItem>
                  <SelectItem value="fixed">{PAUSE_MODE_LABELS.fixed}</SelectItem>
                </SelectPopup>
              </Select>
              <Button type="submit" size="xs" disabled={busy}>
                {busy ? "Saving…" : "Save"}
              </Button>
              <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onCancel}>
                Cancel
              </Button>
            </form>
            {editHint ? <p className="text-xs text-muted-foreground">{editHint}</p> : null}
          </div>
        ) : (
          <span className="inline-flex items-center gap-2">
            <span>
              {minutes !== undefined
                ? `${minutes} min · ${mode === "fixed" ? "force pause" : "when idle"}`
                : "Workspace default"}
            </span>
            {canEdit ? (
              <InlineButton tone="muted" onClick={startEditing}>
                <PencilIcon aria-hidden className="size-3" />
                Change
              </InlineButton>
            ) : null}
          </span>
        )}
      </dd>
    </>
  );
}
