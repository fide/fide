import { FideIcon } from "@fide-work/ui";
import { ServerIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { CommandBlock } from "~/components/CommandBlock";
import { Badge } from "~/components/ui/badge";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { fideCloudAuth } from "./FideCloudProvider";

const defaultFideConnectAvailable = fideCloudAuth !== null && hasCloudPublicConfig();

type HostServerKind = "fide" | "t3";

export function FideRemoteConnectionInstructions({
  fideConnectAvailable = defaultFideConnectAvailable,
}: {
  readonly fideConnectAvailable?: boolean;
}) {
  const [hostServer, setHostServer] = useState<HostServerKind>("fide");

  return (
    <section
      aria-label="How to connect a host"
      className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3.5 text-xs text-muted-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">How to connect a host</span>
        <ToggleGroup
          aria-label="Host software"
          variant="segmented"
          value={[hostServer]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "fide" || value === "t3") setHostServer(value);
          }}
        >
          <Toggle value="fide">
            <FideIcon className="size-3.5" />
            Fide
          </Toggle>
          <Toggle value="t3">
            <ServerIcon className="size-3.5" aria-hidden />
            T3 Code
          </Toggle>
        </ToggleGroup>
      </div>

      {hostServer === "fide" ? (
        <div className="space-y-2.5">
          <div className="space-y-2 rounded-md border border-border/60 bg-background/70 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-medium text-foreground">First-time setup</span>
              <span>
                macOS, Linux. Skip if <code className="font-mono text-foreground">fide</code> is
                already installed.
              </span>
            </div>
            <CommandBlock
              command="curl -fsSL https://fide.work/install.sh | sh"
              className="px-2.5 py-1.5 text-xs"
            />
          </div>

          {fideConnectAvailable ? (
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-background/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">Fide Connect</span>
                  <Badge variant="secondary" size="sm">
                    Automatic
                  </Badge>
                </div>
                <p className="leading-relaxed">
                  Starts the background service and links to your account automatically. Nothing to
                  paste above.
                </p>
                <CommandBlock command="fide connect" className="px-2.5 py-1.5 text-xs" />
                <p className="leading-relaxed">
                  Headless or SSH host? Run{" "}
                  <code className="font-mono text-foreground">fide connect --headless</code> and
                  enter the code on the{" "}
                  <Link
                    to="/connect/device"
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    device approval page
                  </Link>
                  .
                </p>
              </div>

              <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-background/70 p-3">
                <span className="font-medium text-foreground">Direct pairing</span>
                <p className="leading-relaxed">
                  Creates a one-time link to paste into{" "}
                  <span className="font-medium text-foreground">Host</span> above.
                </p>
                <CommandBlock command="fide pair" className="px-2.5 py-1.5 text-xs" />
                <p className="leading-relaxed">
                  From a browser, use a reachable HTTPS address (such as Tailscale HTTPS).
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="leading-relaxed">
                Run on the host, then paste the pairing URL into{" "}
                <span className="font-medium text-foreground">Host</span> above.
              </p>
              <CommandBlock command="fide pair" className="px-2.5 py-1.5 text-xs" />
              <p className="leading-relaxed">
                From a browser, direct pairing needs a reachable HTTPS address (such as Tailscale
                HTTPS).
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-background/70 p-3">
              <span className="font-medium text-foreground">T3 Code Desktop</span>
              <p className="leading-relaxed">
                On the host, open{" "}
                <span className="font-medium text-foreground">Settings → Sharing &amp; access</span>
                , create a pairing link, and paste it into{" "}
                <span className="font-medium text-foreground">Host</span> above.
              </p>
            </div>

            <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-background/70 p-3">
              <span className="font-medium text-foreground">T3 Code CLI</span>
              <p className="leading-relaxed">
                Creates a one-time link to paste into{" "}
                <span className="font-medium text-foreground">Host</span> above.
              </p>
              <CommandBlock command="t3 pair" className="px-2.5 py-1.5 text-xs" />
            </div>
          </div>

          <p className="leading-relaxed">
            From a browser, direct pairing needs a reachable HTTPS address (such as Tailscale
            HTTPS).
          </p>

          <p className="border-t border-border/50 pt-2.5 leading-relaxed">
            Fide is compatible with T3 Code, but is independent and not affiliated with T3 Tools,
            Inc. T3 Code and the T3 Code trademark are separate and owned by T3 Tools, Inc.{" "}
            <a
              href="https://t3.codes/"
              target="_blank"
              rel="noreferrer noopener"
              className="underline underline-offset-2 hover:text-foreground"
            >
              Learn more at t3.codes
            </a>
            .
          </p>
        </div>
      )}
    </section>
  );
}
