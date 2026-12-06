import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";

import { cn } from "cn";

import { useFideAuth, useFideSession } from "./context";
import { PoweredByFide } from "./layout";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, Label } from "@fide-work/ui";

type AuthResult = { readonly error?: { readonly message?: string | undefined } | null };

/** The slice of the auth client the form calls. */
export interface SignInClient {
  readonly signIn: {
    email(input: { email: string; password: string }): Promise<AuthResult>;
  };
  readonly signUp: {
    email(input: { email: string; password: string; name: string }): Promise<AuthResult>;
  };
}

export type SignInMode = "sign-in" | "sign-up";

/** Validates the fields, calls the sign-in service, and returns the message to show on failure. */
export async function submitCredentials(
  client: SignInClient,
  mode: SignInMode,
  fields: { readonly name: string; readonly email: string; readonly password: string },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  const email = fields.email.trim();
  const name = fields.name.trim();
  if (!email || !fields.password) {
    return { ok: false, message: "Enter both email and password." };
  }
  if (mode === "sign-up" && !name) return { ok: false, message: "Enter your name." };
  try {
    const credentials = { email, password: fields.password };
    const result =
      mode === "sign-up"
        ? await client.signUp.email({ ...credentials, name })
        : await client.signIn.email(credentials);
    if (result.error) {
      return {
        ok: false,
        message:
          result.error.message ||
          (mode === "sign-up" ? "Sign up failed. Try again." : "Sign in failed. Try again."),
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "Could not reach the sign-in service. Please try again." };
  }
}

/** Email and password sign-in or sign-up with a Fide account. */
export function FideSignInForm({
  className,
  onSignedIn,
}: {
  readonly className?: string;
  /** Called after the sign-in service accepts the credentials. */
  readonly onSignedIn?: () => void;
}): ReactNode {
  const { authClient } = useFideAuth();
  const id = useId();
  const [mode, setMode] = useState<SignInMode>("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const signUp = mode === "sign-up";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await submitCredentials(authClient, mode, { name, email, password });
      if (result.ok) onSignedIn?.();
      else setError(result.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(event) => void submit(event)}
      aria-busy={busy}
      className={cn("flex flex-col gap-4", className)}
    >
      {signUp ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input
            id={`${id}-name`}
            name="name"
            autoComplete="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
            required
            autoFocus
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-email`}>Email</Label>
        <Input
          id={`${id}-email`}
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={busy}
          required
          autoFocus={!signUp}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-password`}>Password</Label>
        <Input
          id={`${id}-password`}
          name="password"
          type="password"
          autoComplete={signUp ? "new-password" : "current-password"}
          minLength={signUp ? 8 : undefined}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={busy}
          required
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="lg" className="w-full" disabled={busy}>
        {busy
          ? signUp
            ? "Creating account…"
            : "Signing in…"
          : signUp
            ? "Create account"
            : "Sign in"}
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        {signUp ? "Already have an account?" : "New here?"}{" "}
        <button
          type="button"
          className="text-foreground underline underline-offset-4 disabled:opacity-50"
          disabled={busy}
          onClick={() => {
            setMode(signUp ? "sign-in" : "sign-up");
            setError(null);
          }}
        >
          {signUp ? "Sign in" : "Create an account"}
        </button>
      </p>
    </form>
  );
}

export function SignInDialog({
  open,
  onOpenChange,
}: {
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
        <SignInContent onSignedIn={() => onOpenChange(false)} />
        <PoweredByFide />
      </DialogContent>
    </Dialog>
  );
}

function SignInContent({ onSignedIn }: { readonly onSignedIn: () => void }): ReactNode {
  const session = useFideSession();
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
  return <FideSignInForm onSignedIn={onSignedIn} />;
}
