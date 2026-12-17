import { desktopSocial } from "./createFideAuth";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { cn } from "cn";

import { fideApi } from "../api";
import { useFideAuth, useFideSession } from "./context";
import { PoweredByFide } from "./layout";
import { useFideQuery } from "./signOut";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@fide-work/ui";

type AuthResult = { readonly error?: { readonly message?: string | undefined } | null };

export type SocialProviderId = "github" | "google" | "apple";

/** The slice of the auth client the sign-in form calls. */
export interface SignInClient {
  readonly signIn: {
    emailOtp?(input: { email: string; otp: string }): Promise<AuthResult>;
    social?(input: {
      provider: SocialProviderId;
      callbackURL?: string;
      errorCallbackURL?: string;
    }): Promise<AuthResult>;
  };
  readonly emailOtp?: {
    sendVerificationOtp(input: { email: string; type: "sign-in" }): Promise<AuthResult>;
  };
}

const ACCOUNT_NOT_LINKED_MESSAGE =
  "You already have a Fide account. Sign in with your existing method, then link this one in Account settings.";

/** Maps an OAuth callback `?error=` query parameter to a clear user-facing message. */
export function authCallbackErrorMessage(search: string): string | null {
  const raw = new URLSearchParams(search).get("error")?.trim().toLowerCase();
  if (!raw) return null;
  if (raw === "account_not_linked" || raw === "account not linked") {
    return ACCOUNT_NOT_LINKED_MESSAGE;
  }
  if (raw === "access_denied") {
    return "Sign-in was cancelled. Try again or use another method.";
  }
  if (raw === "email_not_found") {
    return "That provider did not return an email address. Try another sign-in method.";
  }
  return "Sign-in could not be completed. Please try again.";
}

/** Validates the email and requests a 6-digit sign-in code. */
export async function sendEmailCode(
  client: Pick<SignInClient, "emailOtp">,
  rawEmail: string,
): Promise<
  { readonly ok: true; readonly email: string } | { readonly ok: false; readonly message: string }
> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) {
    return { ok: false, message: "Enter your email address." };
  }
  if (!client.emailOtp) {
    return { ok: false, message: "Email code sign-in is unavailable in this client." };
  }
  try {
    const result = await client.emailOtp.sendVerificationOtp({ email, type: "sign-in" });
    if (result.error) {
      return {
        ok: false,
        message: result.error.message || "Could not send a sign-in code. Please try again.",
      };
    }
    return { ok: true, email };
  } catch {
    return { ok: false, message: "Could not reach the sign-in service. Please try again." };
  }
}

/** Validates and submits an email sign-in code. */
export async function verifyEmailCode(
  client: Pick<SignInClient, "signIn">,
  fields: { readonly email: string; readonly otp: string },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  const email = fields.email.trim().toLowerCase();
  const otp = fields.otp.trim();
  if (!email || !otp) {
    return { ok: false, message: "Enter the 6-digit code from your email." };
  }
  if (!client.signIn.emailOtp) {
    return { ok: false, message: "Email code sign-in is unavailable in this client." };
  }
  try {
    const result = await client.signIn.emailOtp({ email, otp });
    if (result.error) {
      return {
        ok: false,
        message: result.error.message || "That code is invalid or expired. Request a new code.",
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "Could not reach the sign-in service. Please try again." };
  }
}

function cleanSocialCallbackUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete("error");
    parsed.searchParams.delete("ott");
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/** Starts a social sign-in redirect for GitHub, Google, or Apple. */
export async function startSocialSignIn(
  client: Pick<SignInClient, "signIn">,
  provider: SocialProviderId,
  callbackURL: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  if (!client.signIn.social) {
    return { ok: false, message: "Social sign-in is unavailable in this client." };
  }
  const cleanUrl = cleanSocialCallbackUrl(callbackURL);
  try {
    const desktop = desktopSocial.get(client);
    if (desktop) {
      await desktop.start(provider, false);
      return { ok: true };
    }
    const result = await client.signIn.social({
      provider,
      callbackURL: cleanUrl,
      errorCallbackURL: cleanUrl,
    });
    if (result.error) {
      const msg = result.error.message?.toLowerCase() ?? "";
      return {
        ok: false,
        message:
          msg.includes("account not linked") || msg.includes("account_not_linked")
            ? ACCOUNT_NOT_LINKED_MESSAGE
            : result.error.message || "Could not start sign-in. Please try again.",
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "Could not reach the sign-in service. Please try again." };
  }
}

/** Passwordless (email code, GitHub, Google, Apple) sign-in form. */
export function FideSignInForm({
  className,
  onSignedIn,
  showSocial = true,
}: {
  readonly className?: string;
  /** Called after the sign-in service accepts the credentials. */
  readonly onSignedIn?: () => void;
  /** Whether to render social sign-in buttons above the email form. Defaults to true. */
  readonly showSocial?: boolean;
}): ReactNode {
  const { authClient } = useFideAuth();
  const methods = useFideQuery(fideApi.auth.getAuthMethods, {}) ?? {
    emailOtp: true,
    github: false,
    google: false,
    apple: false,
  };
  const id = useId();
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSentTo, setOtpSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(() =>
    typeof window !== "undefined" ? authCallbackErrorMessage(window.location.search) : null,
  );
  const pending = useRef(false);
  const hasSocial = showSocial && (methods.github || methods.google || methods.apple);

  async function handleSocial(provider: SocialProviderId) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const callbackURL = typeof window !== "undefined" ? window.location.href : "/";
      const result = await startSocialSignIn(authClient, provider, callbackURL);
      if (!result.ok) setError(result.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function handleSendOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const result = await sendEmailCode(authClient, email);
      if (result.ok) {
        setOtpSentTo(result.email);
        setOtp("");
        setStatus(`We sent a 6-digit code to ${result.email}.`);
      } else {
        setError(result.message);
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function handleVerifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !otpSentTo) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await verifyEmailCode(authClient, { email: otpSentTo, otp });
      if (result.ok) onSignedIn?.();
      else setError(result.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function handleResendOtp() {
    if (pending.current || !otpSentTo) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const result = await sendEmailCode(authClient, otpSentTo);
      if (result.ok) setStatus(`Sent a new 6-digit code to ${result.email}.`);
      else setError(result.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {hasSocial ? (
        <div className="flex flex-col gap-2">
          {methods.github ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full"
              disabled={busy}
              onClick={() => void handleSocial("github")}
            >
              Continue with GitHub
            </Button>
          ) : null}
          {methods.google ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full"
              disabled={busy}
              onClick={() => void handleSocial("google")}
            >
              Continue with Google
            </Button>
          ) : null}
          {methods.apple ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full"
              disabled={busy}
              onClick={() => void handleSocial("apple")}
            >
              Continue with Apple
            </Button>
          ) : null}
          <div className="relative my-1 flex items-center">
            <span className="w-full border-t border-border/60" />
            <span className="px-2 text-xs text-muted-foreground">or</span>
            <span className="w-full border-t border-border/60" />
          </div>
        </div>
      ) : null}

      {otpSentTo ? (
        <form
          onSubmit={(event) => void handleVerifyOtp(event)}
          aria-busy={busy}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-otp`}>6-digit code</Label>
            <Input
              id={`${id}-otp`}
              name="otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="123456"
              value={otp}
              onChange={(event) => setOtp(event.target.value)}
              disabled={busy}
              required
              autoFocus
            />
          </div>
          {status ? (
            <p role="status" className="text-sm text-muted-foreground">
              {status}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" size="lg" className="w-full" disabled={busy}>
            {busy ? "Verifying…" : "Verify code"}
          </Button>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <button
              type="button"
              className="text-foreground underline underline-offset-4 disabled:opacity-50"
              disabled={busy}
              onClick={() => {
                setOtpSentTo(null);
                setOtp("");
                setError(null);
                setStatus(null);
              }}
            >
              Use a different email
            </button>
            <button
              type="button"
              className="text-foreground underline underline-offset-4 disabled:opacity-50"
              disabled={busy}
              onClick={() => void handleResendOtp()}
            >
              Resend code
            </button>
          </div>
        </form>
      ) : (
        <form
          onSubmit={(event) => void handleSendOtp(event)}
          aria-busy={busy}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-email`}>Email</Label>
            <Input
              id={`${id}-email`}
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={busy}
              required
              autoFocus
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" size="lg" className="w-full" disabled={busy}>
            {busy ? "Sending code…" : "Continue with email"}
          </Button>
        </form>
      )}
    </div>
  );
}

export function SignInDialog({
  signInForm,
  open,
  onOpenChange,
}: {
  readonly signInForm?: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Your Fide account</DialogTitle>
          <DialogDescription>
            Sign in or create an account. The same account works in every Fide app.
          </DialogDescription>
        </DialogHeader>
        <SignInContent onSignedIn={() => onOpenChange(false)}>{signInForm}</SignInContent>
        <PoweredByFide />
      </DialogContent>
    </Dialog>
  );
}

function SignInContent({
  onSignedIn,
  children,
}: {
  readonly onSignedIn: () => void;
  readonly children?: ReactNode;
}): ReactNode {
  const session = useFideSession();
  const startedSignedOut = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a browser sign-in completes outside the form
  useEffect(() => {
    if (session.isPending) return;
    if (!session.data) startedSignedOut.current = true;
    else if (startedSignedOut.current) {
      startedSignedOut.current = false;
      onSignedIn();
    }
  }, [session.isPending, session.data, onSignedIn]);
  if (session.isPending) {
    return <p className="text-sm text-muted-foreground">Checking your session…</p>;
  }
  if (session.data) {
    return (
      <p className="text-sm text-muted-foreground">
        You are signed in as <span className="text-foreground">{session.data.user.email}</span>.
      </p>
    );
  }
  return children ?? <FideSignInForm onSignedIn={onSignedIn} />;
}
