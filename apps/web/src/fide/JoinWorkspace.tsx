import { T, useGT } from "gt-react";
import { useAction, useMutation } from "convex/react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { SettingsSection } from "./WorkspaceLayout";
import { Input } from "~/components/ui/input";
import { fideApi, fideErrorMessage } from "./workspaceApi";
import { inviteToken } from "./workspaceUrl";

export function JoinWorkspace({
  busy,
  setBusy,
  origin,
  onClose,
  onJoined,
}: {
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly origin: string;
  readonly onClose: () => void;
  readonly onJoined: (publicId: string) => void;
}) {
  const gt = useGT();
  const accept = useMutation(fideApi.invites.accept);
  const requestCode = useAction(fideApi.invites.requestVerification);
  const [link, setLink] = useState("");
  const [verification, setVerification] = useState<{
    workspaceName: string;
    invitedEmail: string;
  } | null>(null);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);

  const [error, setError] = useState<string | null>(null);

  async function submit(sendCode: boolean) {
    if (busy) return;
    const token = inviteToken(link.trim(), origin);
    if (!token) {
      setError(gt`Paste the full workspace invitation link from ${{ origin }}.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (sendCode) {
        await requestCode({ token });
        setSent(true);
        setCode("");
      } else {
        const result = await accept(
          verification ? { token, verificationCode: code.trim() } : { token },
        );
        if (result.status === "accepted") {
          onJoined(result.publicId);
        } else if (result.status === "verification_required") {
          setVerification(result);
        } else {
          setError(result.message);
        }
      }
    } catch (cause) {
      setError(
        fideErrorMessage(
          cause,
          sendCode ? gt`Could not send a verification code.` : gt`Could not join this workspace.`,
        ),
      );
    }
    setBusy(false);
  }

  return (
    <SettingsSection title={gt`Join workspace`}>
      <form
        className="grid grid-cols-1 gap-4 pt-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(Boolean(verification && !sent));
        }}
      >
        <p className="text-muted-foreground">
          {verification
            ? gt`Verify ${{ email: verification.invitedEmail }} to join ${{ workspace: verification.workspaceName }} with your current Fide account.`
            : gt`Paste the invitation link from your email to join with your current Fide account.`}
        </p>
        {!verification ? (
          <Input
            autoFocus
            required
            aria-label={gt`Invitation link`}
            placeholder={gt`Invitation link`}
            value={link}
            disabled={busy}
            onChange={(event) => setLink(event.target.value)}
          />
        ) : sent ? (
          <>
            <Input
              autoFocus
              required
              aria-label={gt`Verification code`}
              placeholder={gt`Six-digit code`}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              value={code}
              disabled={busy}
              onChange={(event) => setCode(event.target.value)}
            />
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void submit(true)}>
              <T>Resend code</T>
            </Button>
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" disabled={busy}>
            {verification && !sent ? gt`Send code` : gt`Join workspace`}
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}
