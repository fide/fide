import { fideApi } from "@fide-work/auth";
import {
  FideSignInForm,
  authCallbackErrorMessage,
  startSocialSignIn,
  useFideAuth,
  useFideQuery,
  type SocialProviderId,
} from "@fide-work/auth/react";
import { FideIcon } from "@fide-work/ui";
import { MailIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Button } from "~/components/ui/button";
import { isElectron } from "~/env";
import { PRIVACY_POLICY_URL, TERMS_URL } from "~/legalLinks";
import { FideDesktopSignIn } from "./FideDesktopSignIn";
import { isT3Desktop } from "./cloudConfig";
import { FideSocialIcon } from "./FideSocialIcon";

export function FideSignInTerms() {
  return (
    <p className="text-center text-xs leading-relaxed text-balance text-muted-foreground [&_a]:whitespace-nowrap [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-3">
      By continuing, you agree to the{" "}
      <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">
        Terms
      </a>{" "}
      and the{" "}
      <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
        Privacy Policy
      </a>
      .
    </p>
  );
}

export type FideSignInProps = {
  readonly onSkip?: (() => void | Promise<void>) | undefined;
};

async function leaveSignIn(button: HTMLButtonElement, skip: () => void | Promise<void>) {
  const page = button.closest("main");
  if (!page || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return skip();
  }

  // The router can unmount this page at any point. Fade an inert copy independently
  // so navigation neither delays the first frame nor cuts off the last one.
  const overlay = page.cloneNode(true) as HTMLElement;
  overlay.inert = true;
  const waves = page.querySelector("canvas");
  if (waves) overlay.querySelector("canvas")?.getContext("2d")?.drawImage(waves, 0, 0);
  document.body.append(overlay);
  const scroller = overlay.querySelector("[data-sign-in-scroll]");
  if (scroller) scroller.scrollTop = page.querySelector("[data-sign-in-scroll]")?.scrollTop ?? 0;
  page.style.visibility = "hidden";
  const fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 220,
    easing: "ease-out",
    fill: "forwards",
  });
  try {
    await Promise.all([fade.finished.finally(() => overlay.remove()), skip()]);
  } finally {
    // Restore the controls if navigation was blocked.
    page.style.visibility = "";
  }
}

export function FideSignIn({ onSkip }: FideSignInProps) {
  const { authClient } = useFideAuth();
  const methods = useFideQuery(fideApi.auth.getAuthMethods, {});
  const [email, setEmail] = useState(false);
  const [busyProvider, setBusyProvider] = useState<SocialProviderId | null>(null);
  const [error, setError] = useState<string | null>(() =>
    typeof window !== "undefined" ? authCallbackErrorMessage(window.location.search) : null,
  );
  const pending = useRef(false);

  async function handleSocial(provider: SocialProviderId) {
    if (pending.current) return;
    pending.current = true;
    setBusyProvider(provider);
    setError(null);
    try {
      const callbackURL = typeof window !== "undefined" ? window.location.href : "/";
      const result = await startSocialSignIn(authClient, provider, callbackURL);
      if (!result.ok) setError(result.message);
    } catch {
      setError("Could not start sign-in. Please try again.");
    }
    pending.current = false;
    setBusyProvider(null);
  }

  return (
    <div className="flex w-full flex-col items-center gap-6">
      {isT3Desktop ? (
        <div className="grid w-full max-w-80 gap-2 text-center">
          <FideDesktopSignIn />
          {onSkip ? (
            <Button
              variant="ghost-muted"
              onClick={(event) => void leaveSignIn(event.currentTarget, onSkip)}
            >
              Look around first
            </Button>
          ) : null}
        </div>
      ) : email ? (
        <div className="flex w-full max-w-80 flex-col gap-2 text-start">
          <FideSignInForm showSocial={false} />
          <Button variant="ghost-muted" onClick={() => setEmail(false)}>
            Back
          </Button>
        </div>
      ) : (
        <div className="grid w-full max-w-60 gap-2.5 text-center">
          <div className="grid [--primary:var(--foreground)] [--primary-foreground:var(--background)]">
            <Button size="lg" disabled={busyProvider !== null} onClick={() => setEmail(true)}>
              <MailIcon aria-hidden className="size-4" /> Continue with email
            </Button>
          </div>
          {methods?.github ? (
            <Button
              size="lg"
              variant="outline"
              disabled={busyProvider !== null}
              onClick={() => void handleSocial("github")}
            >
              <FideSocialIcon provider="github" /> Continue with GitHub
            </Button>
          ) : null}
          {methods?.google ? (
            <Button
              size="lg"
              variant="outline"
              disabled={busyProvider !== null}
              onClick={() => void handleSocial("google")}
            >
              <FideSocialIcon provider="google" /> Continue with Google
            </Button>
          ) : null}
          {methods?.apple ? (
            <Button
              size="lg"
              variant="outline"
              disabled={busyProvider !== null}
              onClick={() => void handleSocial("apple")}
            >
              <FideSocialIcon provider="apple" /> Continue with Apple
            </Button>
          ) : null}
          {error ? (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {onSkip ? (
            <Button
              variant="ghost-muted"
              disabled={busyProvider !== null}
              onClick={(event) => void leaveSignIn(event.currentTarget, onSkip)}
            >
              Look around first
            </Button>
          ) : null}
        </div>
      )}
      <FideSignInTerms />
    </div>
  );
}

// Paint once. The same bitmap scales with the window without a resize or animation loop.
function drawWaves(canvas: HTMLCanvasElement | null) {
  const context = canvas?.getContext("2d");
  if (!canvas || !context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#81abff";
  for (let row = 0; row < 52; row++) {
    context.globalAlpha = 0.15 + 0.55 * Math.cos(row * 0.09) ** 4;
    for (let x = 0; x < canvas.width; x += 6) {
      const angle = (x / canvas.width) * 2 * Math.PI;
      const y =
        134 +
        3.9 * row +
        44 * Math.sin(angle + 0.055 * row) -
        80 * Math.cos(angle) * Math.cos(row * 0.06);
      context.fillRect(x, y, 2.6, 2.6);
    }
  }
}

export function FideSignInPage({ children }: { readonly children: ReactNode }) {
  return (
    <main className="fixed inset-0 z-50 flex flex-col bg-background text-foreground">
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div data-sign-in-scroll className="min-h-0 flex-1 overflow-y-auto">
        <div className="relative isolate flex min-h-full flex-col items-center justify-center overflow-hidden bg-linear-to-t from-primary/15 to-transparent to-50% px-5 pt-10 pb-32 text-center">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 -z-10 opacity-25"
            style={{
              backgroundImage:
                "radial-gradient(circle, currentColor 0.6px, transparent 1px), radial-gradient(circle, currentColor 0.5px, transparent 1px)",
              backgroundSize: "79px 113px, 137px 71px",
              maskImage: "radial-gradient(ellipse 240px 300px, transparent 60%, black)",
            }}
          />
          <canvas
            aria-hidden
            ref={drawWaves}
            width={2160}
            height={240}
            className="pointer-events-none absolute bottom-0 -z-10 h-30 w-full min-w-180"
          />
          <FideIcon className="mb-6 size-12" />
          <h1 className="text-3xl leading-tight font-semibold tracking-tighter sm:text-4xl/10">
            <span className="sr-only">Fide. </span>One workspace
            <br />
            for every agent.
          </h1>
          <p className="mt-3.5 mb-7 max-w-96 text-sm leading-normal text-balance text-muted-foreground">
            Your team controls what agents know, where they run, and how they work together.
          </p>
          {children}
        </div>
      </div>
    </main>
  );
}
