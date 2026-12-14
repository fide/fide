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
  const { createWorkspace, joinWorkspace, requestInviteVerification, createWorkspaceNote } =
    useFideWorkspaceActions();
  const nameId = useId();
  const inviteId = useId();
  const codeId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"create" | "join" | "verify" | null>(null);
  const [pendingVerify, setPendingVerify] = useState<{
    readonly token: string;
    readonly workspaceName: string;
    readonly invitedEmail: string;
    readonly codeSent: boolean;
  } | null>(null);
  const [verificationCode, setVerificationCode] = useState("");
  const [error, setError] = useState<{ action: "create" | "join"; message: string } | null>(null);

  function close() {
    setError(null);
    setPendingVerify(null);
    setVerificationCode("");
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
      if (token) {
        const result = await joinWorkspace(token);
        if (result.status === "accepted") {
          close();
        } else if (result.status === "verification_required") {
          setPendingVerify({
            token,
            workspaceName: result.workspaceName,
            invitedEmail: result.invitedEmail,
            codeSent: false,
          });
          setVerificationCode("");
        } else {
          setError({ action: "join", message: result.message });
        }
      } else {
        await createWorkspace(value);
        close();
      }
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

  async function sendVerificationCode() {
    if (!pendingVerify || busy) return;
    setBusy("verify");
    setError(null);
    try {
      await requestInviteVerification(pendingVerify.token);
      setPendingVerify({ ...pendingVerify, codeSent: true });
    } catch (cause) {
      setError({
        action: "join",
        message: cloudErrorMessage(cause, "Could not send a verification code. Try again."),
      });
    } finally {
      setBusy(null);
    }
  }

  async function submitVerificationCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingVerify || !verificationCode.trim() || busy) return;
    setBusy("verify");
    setError(null);
    try {
      const result = await joinWorkspace(pendingVerify.token, verificationCode.trim());
      if (result.status === "accepted") {
        close();
      } else if (result.status === "invalid_code") {
        setError({ action: "join", message: result.message });
      }
    } catch (cause) {
      setError({
        action: "join",
        message: cloudErrorMessage(cause, "Could not verify that code. Try again."),
      });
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
            {pendingVerify ? (
              <div className="space-y-2 pt-4">
                <p className="text-xs text-muted-foreground">
                  This invitation to <strong>{pendingVerify.workspaceName}</strong> was sent to{" "}
                  <strong>{pendingVerify.invitedEmail}</strong>. Verify that mailbox to join on your
                  current Fide account without changing your sign-in email.
                </p>
                {pendingVerify.codeSent ? (
                  <form
                    onSubmit={(event) => void submitVerificationCode(event)}
                    className="space-y-2"
                  >
                    <Label htmlFor={codeId}>6-digit verification code</Label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id={codeId}
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder="123456"
                        value={verificationCode}
                        readOnly={busy !== null}
                        onChange={(event) => setVerificationCode(event.target.value)}
                        required
                        className="min-w-40 flex-1"
                      />
                      <Button type="submit" disabled={busy !== null || !verificationCode.trim()}>
                        {busy === "verify" ? "Verifying…" : "Join workspace"}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => void sendVerificationCode()}
                    >
                      {busy === "verify"
                        ? "Sending…"
                        : `Send code to ${pendingVerify.invitedEmail}`}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => setPendingVerify(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
                {error?.action === "join" ? (
                  <p role="alert" className="text-sm text-destructive">
                    {error.message}
                  </p>
                ) : null}
              </div>
            ) : (
              <form
                onSubmit={(event) => void submit(event, "join")}
                aria-busy={busy === "join"}
                className="space-y-2 pt-4"
              >
                <Label htmlFor={inviteId}>Workspace invite link</Label>
                <p className="text-xs text-muted-foreground">
                  Paste the single-use link from your workspace invitation email.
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
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
