import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { StandalonePage } from "~/components/ui/standalone-page";
import { confirmationCode } from "./approval";

const auth = createAuthClient({
  baseURL: new URL("/fide/api/auth", window.location.href).href,
  plugins: [emailOTPClient()],
});

export function FideApproval() {
  const requestId = new URL(window.location.href).searchParams.get("frontend") ?? "";
  const code = confirmationCode(requestId);
  return (
    <StandalonePage>
      <h1 className="text-xl font-semibold">Sign in to the Fide frontend</h1>
      <div className="mt-4 grid gap-4 text-sm">
        {code ? (
          <Approval key={requestId} requestId={requestId} code={code} />
        ) : (
          <p role="alert">Invalid request. Start again from the desktop app.</p>
        )}
      </div>
    </StandalonePage>
  );
}

function Approval({ requestId, code }: { requestId: string; code: string }) {
  const session = auth.useSession();
  const email = session.data?.user.email;
  const [sentTo, setSentTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState("");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not reach Fide. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function respond(approve: boolean) {
    const result = await auth.$fetch<{ success: boolean }>("/frontend/respond", {
      method: "POST",
      body: { requestId, approve, email },
    });
    if (!result.data?.success)
      throw new Error(
        "This request expired, was answered or the account changed. Start again in the desktop app.",
      );
    setOutcome(approve ? "Approved. Return to the desktop app." : "Sign-in denied.");
  }

  if (outcome) return <p role="status">{outcome}</p>;
  if (session.isPending) return <p role="status">Checking your account…</p>;
  if (session.error)
    return <p role="alert">Could not load your Fide account. Reload to try again.</p>;
  return (
    <>
      {email ? (
        <>
          <p>
            Only approve if you started sign-in and the desktop shows this code. Approval grants
            access to your Fide account and workspaces for one hour or until the window reloads.
          </p>
          <strong className="text-center font-mono text-2xl">{code}</strong>
          <Button disabled={busy} onClick={() => void run(() => respond(true))}>
            Continue as {email}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void run(() => respond(false))}>
            Deny
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await auth.signOut();
                if (result.error) throw new Error("Could not sign out. Try again.");
                setSentTo("");
              })
            }
          >
            Use another Fide account
          </Button>
        </>
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const value = String(new FormData(event.currentTarget).get("value")).trim();
            void run(async () => {
              if (!sentTo) {
                const result = await auth.emailOtp.sendVerificationOtp({
                  email: value,
                  type: "sign-in",
                });
                if (result.error)
                  throw new Error(result.error.message || "Could not send the code.");
                setSentTo(value);
              } else {
                const result = await auth.signIn.emailOtp({ email: sentTo, otp: value });
                if (result.error)
                  throw new Error(result.error.message || "Invalid code. Try again.");
                await session.refetch();
              }
            });
          }}
        >
          <label htmlFor="fide-login">
            {sentTo ? `Enter the code sent to ${sentTo}` : "Fide account email"}
          </label>
          <Input
            key={sentTo}
            required
            id="fide-login"
            name="value"
            type={sentTo ? "text" : "email"}
            autoComplete={sentTo ? "one-time-code" : "email"}
          />
          <Button type="submit" disabled={busy}>
            {sentTo ? "Verify code" : "Email me a code"}
          </Button>
          {sentTo && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setSentTo("")}>
              Change email or resend
            </Button>
          )}
        </form>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
