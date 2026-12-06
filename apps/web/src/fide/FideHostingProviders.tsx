import { BoatIcon, E2BIcon, FideIcon, FlyIoIcon } from "@fide-work/ui";
import { type FormEvent, type SVGProps, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import type { CloudHostKind } from "./convexApi";
import { FideField } from "./FideField";

export function FideHostLogo({ className, ...props }: SVGProps<SVGSVGElement>) {
  return <FideIcon aria-hidden className={cn("size-3.5 shrink-0", className)} {...props} />;
}

export function SpritesHostLogo({ className, ...props }: SVGProps<SVGSVGElement>) {
  return <FlyIoIcon aria-hidden className={cn("size-3.5 shrink-0", className)} {...props} />;
}

export function E2bHostLogo({ className, ...props }: SVGProps<SVGSVGElement>) {
  return <E2BIcon aria-hidden className={cn("h-2.5 w-auto shrink-0", className)} {...props} />;
}

export function BoatHostLogo({ className, ...props }: SVGProps<SVGSVGElement>) {
  return <BoatIcon aria-hidden className={cn("size-3.5 shrink-0", className)} {...props} />;
}

export function HostKindLogo({
  kind,
  className,
}: {
  readonly kind: CloudHostKind;
  readonly className?: string;
}) {
  switch (kind) {
    case "sprites":
      return <SpritesHostLogo className={className} />;
    case "boat":
      return <BoatHostLogo className={className} />;
    case "e2b":
      return <E2bHostLogo className={className} />;
  }
}

export function FideHostingProviderConnect({
  hostKind,
  initialName,
  replacing = false,
  boatOAuthEnabled = false,
  busy,
  error,
  onConnect,
  onBeginBoatOAuth,
  onCancel,
}: {
  readonly hostKind: CloudHostKind;
  readonly initialName?: string;
  readonly replacing?: boolean;
  readonly boatOAuthEnabled?: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onConnect: (input: {
    readonly hostKind: CloudHostKind;
    readonly name: string;
    readonly apiKey: string;
  }) => Promise<void>;
  readonly onBeginBoatOAuth?: () => Promise<void>;
  /** Omit when there is nothing to go back to, which hides Cancel. */
  readonly onCancel?: (() => void) | undefined;
}) {
  const isSprites = hostKind === "sprites";
  const isBoat = hostKind === "boat";
  const canUseBoatOAuth = isBoat && boatOAuthEnabled && Boolean(onBeginBoatOAuth) && !isElectron;
  const [useApiKeyFallback, setUseApiKeyFallback] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name")).trim();
    const apiKey = String(data.get("apiKey")).trim();
    if (!name || !apiKey) return;
    void onConnect({ hostKind, name, apiKey });
  }

  if (canUseBoatOAuth && !useApiKeyFallback) {
    return (
      <div
        aria-busy={busy}
        className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs"
      >
        <div className="flex items-center gap-2 font-medium text-foreground">
          <BoatHostLogo className="text-muted-foreground" />
          <span>{replacing ? "Reconnect Boat account" : "Connect Boat account"}</span>
        </div>
        <p className="text-muted-foreground">
          Sign in with your Boat account to run sandboxes billed to your own Boat machines. Boat
          asks you to approve the sandbox permissions Fide needs.
        </p>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => void onBeginBoatOAuth?.()}>
            <BoatHostLogo />
            {busy ? "Opening Boat…" : "Sign in with Boat"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setUseApiKeyFallback(true)}
          >
            Or paste API key
          </Button>
          {onCancel ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={submit}
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <HostKindLogo kind={hostKind} className="text-muted-foreground" />
        <span>
          {replacing
            ? isSprites
              ? "Replace Fly.io Sprites key"
              : isBoat
                ? "Replace Boat API key"
                : "Replace E2B key"
            : isSprites
              ? "Connect Fly.io Sprites account"
              : isBoat
                ? "Connect Boat account"
                : "Connect E2B account"}
        </span>
      </div>
      <p className="text-muted-foreground">
        {isSprites ? (
          <>
            Create a bearer token in the Fly.io Sprites org that should own and pay for these
            sandboxes.{" "}
            <a className="underline" href="https://sprites.dev" target="_blank" rel="noreferrer">
              Open Fly.io Sprites
            </a>
          </>
        ) : isBoat ? (
          <>
            {isElectron && boatOAuthEnabled
              ? "Sign in with Boat is available in the Fide web app. In the desktop app, paste a Boat API key instead. "
              : "Create an API key in the Boat account that should own and pay for these sandboxes. "}
            <a className="underline" href="https://boat.dev" target="_blank" rel="noreferrer">
              Open Boat
            </a>
          </>
        ) : (
          <>
            Create a dedicated key named Fide in the E2B project that should own and pay for these
            sandboxes.{" "}
            <a
              className="underline"
              href="https://console.e2b.dev/?tab=keys"
              target="_blank"
              rel="noreferrer"
            >
              Open E2B API keys
            </a>
          </>
        )}
      </p>
      <FideField
        id="fide-host-label"
        label={isSprites || isBoat ? "Account label" : "Project label"}
      >
        <Input
          id="fide-host-label"
          name="name"
          size="sm"
          defaultValue={initialName ?? (isBoat ? "Boat" : undefined)}
          maxLength={80}
          required
          disabled={busy}
          autoFocus={!replacing}
        />
      </FideField>
      <FideField
        id="fide-host-key"
        label={isSprites ? "Sprites API token" : isBoat ? "Boat API key" : "E2B API key"}
      >
        <Input
          id="fide-host-key"
          name="apiKey"
          type="password"
          size="sm"
          autoComplete="off"
          maxLength={512}
          required
          disabled={busy}
          autoFocus={replacing}
        />
      </FideField>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Checking key…" : replacing ? "Save key" : "Connect"}
        </Button>
        {canUseBoatOAuth ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setUseApiKeyFallback(false)}
          >
            Sign in with Boat instead
          </Button>
        ) : null}
        {onCancel ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}
