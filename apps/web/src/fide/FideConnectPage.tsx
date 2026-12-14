import { FideSignInForm, signOutOfFide, useFideAuth, useFideSession } from "@fide-work/auth/react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { StandalonePage, StandalonePageHeader } from "~/components/ui/standalone-page";
import { FideSignIn, FideSignInPage, type FideSignInProps, FideSignInTerms } from "./FideSignIn";
import { useFideAccountId } from "./useFideAccountId";

/** The page the CLI's browser steps share: the standalone card plus Fide's sign-in. */
export function FideConnectPage({
  context,
  title,
  description,
  children,
}: {
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <StandalonePage>
      <StandalonePageHeader context={context} title={title} description={description} />
      {children ? <div className="mt-6 flex flex-col gap-4">{children}</div> : null}
    </StandalonePage>
  );
}

/** Signs out and leaves the page on the sign-in form, so the person can approve as another account. */
export function FideConnectSignOut({ label }: { readonly label: string }) {
  const { authClient } = useFideAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function signOut() {
    setBusy(true);
    setError(null);
    try {
      const result = await signOutOfFide(authClient);
      if (result.error) setError(result.error.message || "Could not sign out.");
    } catch {
      setError("Could not sign out.");
    }
    setBusy(false);
  }
  return (
    <>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => void signOut()}>
        {label}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * Renders `children` for a signed-in Fide account. Otherwise it shows what is happening: the
 * session loading, failing, or rejected by the backend, or the sign-in form.
 */
export function FideConnectAccountGate({
  signedOut,
  children,
}: {
  readonly signedOut?: ReactNode;
  readonly children: (account: { readonly email: string }) => ReactNode;
}) {
  const session = useFideSession();
  const { accountId, sessionFailed } = useFideAccountId();
  // Better Auth refetches /get-session on tab focus, which briefly flips accountId back to
  // undefined. Keep the sign-in form mounted once signed-out state has settled so switching tabs
  // to copy an email code never wipes the form.
  const [settledSignedOut, setSettledSignedOut] = useState(false);
  if (accountId === null && !session.data && !settledSignedOut) {
    setSettledSignedOut(true);
  } else if (typeof accountId === "string" && settledSignedOut) {
    setSettledSignedOut(false);
  }
  if (sessionFailed) {
    return (
      <>
        <p role="alert" className="text-sm text-destructive">
          Could not check your session.
        </p>
        <Button type="button" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </>
    );
  }
  if (accountId === undefined && !settledSignedOut) {
    return <p className="text-sm text-muted-foreground">Checking your session…</p>;
  }
  if (accountId === null || accountId === undefined) {
    // A session the backend rejects cannot approve anything, so the way forward is a new one.
    return session.data ? (
      <>
        <p role="alert" className="text-sm text-destructive">
          Your session could not be verified. Sign out and sign in again.
        </p>
        <FideConnectSignOut label="Sign out" />
      </>
    ) : (
      (signedOut ?? (
        <>
          <FideSignInForm />
          <FideSignInTerms />
        </>
      ))
    );
  }
  return children({ email: session.data?.user.email ?? "" });
}

export function FideLoginGate({
  children,
  onSkip,
}: FideSignInProps & { readonly children: ReactNode }) {
  return (
    <FideSignInPage>
      <FideConnectAccountGate signedOut={<FideSignIn onSkip={onSkip} />}>
        {() => children}
      </FideConnectAccountGate>
    </FideSignInPage>
  );
}
