import { type FormEvent, type ReactNode, useState } from "react";

import { useFideAuth, useFideSession } from "./context";
import { SettingsRow, SettingsSection } from "./layout";
import { Button, Input } from "@fide-work/ui";

const NAME_MAX_LENGTH = 80;
const SAVE_FAILED = "Could not save your name. Please try again.";

/** The trimmed name when it can be saved over `current`, otherwise null. */
export function nameToSave(draft: string, current: string): string | null {
  const trimmed = draft.trim();
  return trimmed === "" || trimmed === current ? null : trimmed;
}

/** Saves the account name and returns the message to show when it could not be saved. */
export async function saveAccountName(
  updateUser: (input: { name: string }) => Promise<{ error: { message?: string | undefined } | null }>,
  name: string,
): Promise<string | null> {
  try {
    const result = await updateUser({ name });
    return result.error ? result.error.message || SAVE_FAILED : null;
  } catch {
    return SAVE_FAILED;
  }
}

/** The signed-in account's email and editable name. Renders nothing while signed out. */
export function AccountSection(): ReactNode {
  const { data } = useFideSession();
  if (!data) return null;
  return (
    <SettingsSection title="Account">
      <SettingsRow title="Email" control={<span className="text-sm break-all">{data.user.email}</span>} />
      <NameRow name={data.user.name} />
    </SettingsSection>
  );
}

function NameRow({ name }: { readonly name: string }): ReactNode {
  const { authClient } = useFideAuth();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toSave = nameToSave(draft, name);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (toSave === null || busy) return;
    setBusy(true);
    setError(null);
    const message = await saveAccountName((input) => authClient.updateUser(input), toSave);
    setBusy(false);
    if (message) setError(message);
    else setEditing(false);
  }

  if (!editing) {
    return (
      <SettingsRow
        title="Name"
        control={
          <Button
            variant="outline"
            onClick={() => {
              setDraft(name);
              setError(null);
              setEditing(true);
            }}
          >
            <span className="break-words">{name || "Not set"}</span>
          </Button>
        }
      />
    );
  }
  return (
    <SettingsRow
      title="Name"
      error={error}
      control={
        <form
          onSubmit={(event) => void save(event)}
          aria-busy={busy}
          className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-96"
        >
          <Input
            name="name"
            aria-label="Name"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={NAME_MAX_LENGTH}
            disabled={busy}
            autoFocus
          />
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setError(null);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="outline" disabled={toSave === null || busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </form>
      }
    />
  );
}
