import { FideSignInForm, useFideSession } from "@fide-work/auth/react";
import { FideLogo } from "@fide-work/ui";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useConvexAuth } from "convex/react";
import { useState, type FormEvent, type ReactNode } from "react";

import { connectPairing } from "~/connection/onboarding";
import { useAtomCommand } from "~/state/use-atom-command";
import { CommandBlock } from "~/components/CommandBlock";
import { SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { fideCloudAuth } from "./FideCloudProvider";
import { FideSandboxList } from "./FideSandboxList";
import { FideField } from "./FideField";
import { FideSocialIcon } from "./FideSocialIcon";

/** Fide's sign-in and onboarding dialog, opened from the account menu and the sign-in rows. */
export function FideWelcomeDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <div className="flex flex-col p-10">
          <FideLogo className="mb-8 text-2xl" />
          <WelcomeContent title={<DialogTitle>Welcome</DialogTitle>} />
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * Sign-in and onboarding inside the dialog popup; each opening starts on the sign-in view again.
 */
function WelcomeContent({ title }: { readonly title: ReactNode }) {
  const [pairing, setPairing] = useState(!fideCloudAuth);
  return (
    <div className="flex flex-col">
      {title}
      {pairing ? (
        <div className="mt-6">
          <FidePairForm onBack={fideCloudAuth ? () => setPairing(false) : undefined} />
        </div>
      ) : fideCloudAuth ? (
        <>
          <CloudAccess />
          <Button variant="link" className="mt-4 w-full" onClick={() => setPairing(true)}>
            Pair with a link instead
          </Button>
        </>
      ) : null}
    </div>
  );
}

function CloudAccess() {
  const session = useFideSession();
  const convex = useConvexAuth();
  if (session.isPending || (session.data && convex.isLoading)) {
    return <p className="mt-6 text-sm text-muted-foreground">Checking your session…</p>;
  }
  // Signed in, or a session that needs attention: show the account and its sandboxes.
  if (session.data || session.error) {
    return (
      <div className="mt-6">
        <SettingsSection title="Environments" hideTitle>
          <FideSandboxList autoConnect />
        </SettingsSection>
      </div>
    );
  }
  return (
    <>
      <SocialSignIn />
      <Divider />
      <FideSignInForm />
    </>
  );
}

// Placeholders until the Fide backend offers these providers; they stay disabled so nothing
// pretends to sign in.
function SocialSignIn() {
  return (
    <Tooltip>
      <TooltipTrigger render={<div className="mt-6 flex flex-col gap-2" />}>
        <Button size="lg" variant="outline" className="w-full" disabled>
          <FideSocialIcon provider="google" />
          Continue with Google
        </Button>
        <div className="grid grid-cols-3 gap-2">
          <Button size="lg" variant="outline" disabled aria-label="Continue with Apple">
            <FideSocialIcon provider="apple" />
          </Button>
          <Button size="lg" variant="outline" disabled aria-label="Continue with GitHub">
            <FideSocialIcon provider="github" />
          </Button>
          <Button size="lg" variant="outline" disabled aria-label="Continue with Microsoft">
            <FideSocialIcon provider="microsoft" />
          </Button>
        </div>
      </TooltipTrigger>
      <TooltipPopup>Coming soon</TooltipPopup>
    </Tooltip>
  );
}

function Divider() {
  return (
    <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      or
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

function FidePairForm({ onBack }: { readonly onBack?: (() => void) | undefined }) {
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const pairingUrl = String(new FormData(event.currentTarget).get("pairingUrl")).trim();
    setBusy(true);
    setError(null);
    // Success adds the computer as an environment, and the home screen then leaves for the app.
    const result = await connect({ pairingUrl });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : "Could not pair this environment.");
    }
    setBusy(false);
  }
  return (
    <form onSubmit={(event) => void submit(event)} aria-busy={busy} className="flex flex-col gap-4">
      <FideField id="fide-pairing-link" label="Pairing link">
        <Input
          id="fide-pairing-link"
          name="pairingUrl"
          type="url"
          placeholder="https://…/pair#…"
          required
          autoFocus
        />
      </FideField>
      <div className="flex flex-col gap-2 text-xs text-muted-foreground">
        <p>
          Run <code className="font-mono text-foreground">fide pair</code> on the computer you want
          to connect (or <code className="font-mono text-foreground">t3 pair</code> for T3 Code):
        </p>
        <CommandBlock command="fide pair" />
        <p>
          Or, on a device already connected to that computer, open{" "}
          <span className="text-foreground">Settings → Sharing & access → Create link</span>.
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="lg" className="w-full" disabled={busy}>
        {busy ? "Pairing…" : "Pair"}
      </Button>
      {onBack ? (
        <Button type="button" variant="ghost" className="w-full" onClick={onBack}>
          Back to sign in
        </Button>
      ) : null}
    </form>
  );
}
