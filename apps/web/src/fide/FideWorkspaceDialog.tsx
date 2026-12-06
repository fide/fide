import { inviteTokenFromLink } from "@fide-work/auth";
import { useFideWorkspaceActions } from "@fide-work/auth/react";
import { type FormEvent, useId, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { cloudErrorMessage } from "./convexApi";

export function FideWorkspaceDialog({
  open,
  onClose,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const { createWorkspace, joinWorkspace, createWorkspaceNote } = useFideWorkspaceActions();
  const nameId = useId();
  const inviteId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [error, setError] = useState<{ action: "create" | "join"; message: string } | null>(null);

  function close() {
    setError(null);
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>, action: "create" | "join") {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value") ?? "").trim();
    if (busy || !value) return;
    const token = action === "join" ? inviteTokenFromLink(value) : null;
    if (action === "join" && !token) {
      setError({ action, message: "Paste the full workspace invite link." });
      return;
    }

    setBusy(action);
    setError(null);
    try {
      if (token) await joinWorkspace(token);
      else await createWorkspace(value);
      close();
    } catch (cause) {
      const fallback =
        action === "join"
          ? "Could not join this workspace. Try again."
          : "Could not create your workspace. Try again.";
      setError({ action, message: cloudErrorMessage(cause, fallback) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) close();
      }}
    >
      <DialogPopup initialFocus={nameInput} showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Create or join a workspace</DialogTitle>
          <DialogDescription>
            Fide switches to the workspace when you create or join it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="divide-y divide-border/60">
            <form
              onSubmit={(event) => void submit(event, "create")}
              aria-busy={busy === "create"}
              className="space-y-2 pb-4"
            >
              <Label htmlFor={nameId}>Workspace name</Label>
              {createWorkspaceNote ? (
                <p className="text-xs text-muted-foreground">{createWorkspaceNote}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  ref={nameInput}
                  id={nameId}
                  name="value"
                  maxLength={80}
                  required
                  readOnly={busy !== null}
                  className="min-w-40 flex-1"
                />
                <Button type="submit" disabled={busy !== null}>
                  {busy === "create" ? "Creating…" : "Create workspace"}
                </Button>
              </div>
              {error?.action === "create" ? (
                <p role="alert" className="text-sm text-destructive">
                  {error.message}
                </p>
              ) : null}
            </form>
            <form
              onSubmit={(event) => void submit(event, "join")}
              aria-busy={busy === "join"}
              className="space-y-2 pt-4"
            >
              <Label htmlFor={inviteId}>Workspace invite link</Label>
              <p className="text-xs text-muted-foreground">
                Use the link from an invite email or ask a workspace owner to share one.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id={inviteId}
                  name="value"
                  type="url"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  readOnly={busy !== null}
                  className="min-w-40 flex-1"
                />
                <Button type="submit" variant="outline" disabled={busy !== null}>
                  {busy === "join" ? "Joining…" : "Join workspace"}
                </Button>
              </div>
              {error?.action === "join" ? (
                <p role="alert" className="text-sm text-destructive">
                  {error.message}
                </p>
              ) : null}
            </form>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
