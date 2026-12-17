import { T, Var, useGT } from "gt-react";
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
      <h1 className="text-xl font-semibold">
        <T>Sign in to the Fide frontend</T>
      </h1>
      <div className="mt-4 grid gap-4 text-sm">
        {code ? (
          <Approval key={requestId} requestId={requestId} code={code} />
        ) : (
          <p role="alert">
            <T>Invalid request. Start again from the desktop app.</T>
          </p>
        )}
      </div>
    </StandalonePage>
  );
}

function Approval({ requestId, code }: { requestId: string; code: string }) {
  const gt = useGT();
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
      setError(cause instanceof Error ? cause.message : gt`Could not reach Fide. Try again.`);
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
        gt`This request expired, was answered or the account changed. Start again in the desktop app.`,
      );
    setOutcome(approve ? gt`Approved. Return to the desktop app.` : gt`Sign-in denied.`);
  }

  if (outcome) return <p role="status">{outcome}</p>;
  if (session.isPending)
    return (
      <p role="status">
        <T>Checking your account…</T>
      </p>
    );
  if (session.error)
    return (
      <p role="alert">
        <T>Could not load your Fide account. Reload to try again.</T>
      </p>
    );
  return (
    <>
      {email ? (
        <>
          <p>
            <T>
              Only approve if you started sign-in and the desktop shows this code. Approval grants
              access to your Fide account and workspaces for one hour or until the window reloads.
            </T>
          </p>
          <strong className="text-center font-mono text-2xl">{code}</strong>
          <Button disabled={busy} onClick={() => void run(() => respond(true))}>
            <T>
              Continue as <Var>{email}</Var>
            </T>
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void run(() => respond(false))}>
            <T>Deny</T>
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await auth.signOut();
                if (result.error) throw new Error(gt`Could not sign out. Try again.`);
                setSentTo("");
              })
            }
          >
            <T>Use another Fide account</T>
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
                  throw new Error(result.error.message || gt`Could not send the code.`);
                setSentTo(value);
              } else {
                const result = await auth.signIn.emailOtp({ email: sentTo, otp: value });
                if (result.error)
                  throw new Error(result.error.message || gt`Invalid code. Try again.`);
                await session.refetch();
              }
            });
          }}
        >
          <label htmlFor="fide-login">
            {sentTo ? gt`Enter the code sent to ${{ sentTo }}` : gt`Fide account email`}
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
            {sentTo ? gt`Verify code` : gt`Email me a code`}
          </Button>
          {sentTo && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setSentTo("")}>
              <T>Change email or resend</T>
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
