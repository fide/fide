import { Children, useState } from "react";
import { CopyIcon, ArrowUpRightIcon } from "lucide-react";
import { ensureLocalApi } from "~/localApi";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import {
  AlertDialog,
  AlertDialogPopup,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogClose,
} from "~/components/ui/alert-dialog";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { assistantGuides } from "./assistantGuides";
import { setupCommands } from "./setupCommands";

const methods = ["Assistant", "Prompt", "MCP URL", "Command"] as const;

async function openSetupLink(url: string) {
  try {
    await ensureLocalApi().shell.openExternal(url);
  } catch {
    toastManager.add({ type: "error", title: "Could not open the setup page" });
  }
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toastManager.add({ type: "success", title: "Copied to clipboard" });
  } catch {
    toastManager.add({
      type: "error",
      title: "Could not copy to clipboard",
      description: "Select the text and copy it manually.",
    });
  }
}

export default function ConnectGuide({
  endpoint,
  serverName,
  workspace,
  full,
  onProjects,
}: {
  endpoint: string;
  serverName: string;
  workspace: string;
  full: boolean;
  onProjects: () => void;
}) {
  const [method, setMethod] = useState<(typeof methods)[number]>("Assistant");
  const [selected, setSelected] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);
  const commands = setupCommands(endpoint, serverName);
  const copy = (value: string, label: string) => (
    <div className="mt-2 flex min-w-0 items-center gap-2 rounded-lg border bg-muted/25 p-2">
      <code className="min-w-0 flex-1 select-text text-xs text-foreground [overflow-wrap:anywhere]">
        {value}
      </code>
      <Button
        size="sm"
        variant="ghost"
        aria-label={label}
        onClick={() => (full ? setPending(value) : void copyText(value))}
      >
        <CopyIcon aria-hidden /> Copy
      </Button>
    </div>
  );
  const guides = assistantGuides(endpoint, serverName, commands, workspace, onProjects, copy);
  const guide = guides[selected]!;
  const { link, screenshot } = guide;
  return (
    <>
      <div className="flex flex-wrap gap-x-5 border-b" role="group" aria-label="Setup method">
        {methods.map((item) => (
          <button
            key={item}
            type="button"
            className="border-b-2 border-transparent py-2 text-sm text-muted-foreground hover:text-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
            aria-pressed={method === item}
            onClick={() => setMethod(item)}
          >
            {item}
          </button>
        ))}
      </div>
      {method === "Assistant" && (
        <>
          <div
            className="grid grid-cols-[repeat(auto-fit,minmax(5rem,1fr))] gap-1"
            role="group"
            aria-label="Choose an assistant"
          >
            {guides.map(({ name, logo: Logo }, index) => (
              <button
                type="button"
                key={name}
                aria-pressed={selected === index}
                onClick={() => setSelected(index)}
                className="flex flex-col items-center gap-2 rounded-lg border border-transparent px-1 py-3 text-xs text-muted-foreground hover:bg-accent/50 aria-pressed:border-border aria-pressed:bg-muted/40 aria-pressed:text-foreground"
              >
                <Logo className="size-5 text-foreground" aria-hidden />
                {name}
              </button>
            ))}
          </div>
          <div className="divide-y rounded-xl border text-sm">
            <div className="flex flex-wrap items-center gap-3 p-4">
              <guide.logo className="size-5" aria-hidden />
              <div className="me-auto">
                <h3 className="font-medium">
                  {guide.name === "T3 Code"
                    ? "Use in T3 Code"
                    : guide.name === "Other"
                      ? "Connect another assistant"
                      : `Add Fide to ${guide.name}`}
                </h3>
                <p className="text-xs text-muted-foreground">{guide.method}</p>
              </div>
              {link && (
                <Button size="sm" variant="outline" onClick={() => void openSetupLink(link.href)}>
                  {link.label}
                  <ArrowUpRightIcon aria-hidden />
                </Button>
              )}
            </div>
            <div className="space-y-4 p-4">
              <ol className="space-y-3">
                {Children.map(guide.steps, (step, index) => (
                  <li className="flex items-start gap-3 text-muted-foreground">
                    <span className="grid size-5 shrink-0 place-items-center rounded-full border text-xs">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1 leading-relaxed">{step}</div>
                  </li>
                ))}
              </ol>
              {screenshot && (
                <>
                  <button
                    type="button"
                    className="block w-full cursor-zoom-in rounded-lg border bg-muted/30"
                    onClick={() => setZoom(true)}
                    aria-label={`Enlarge ${screenshot.caption}`}
                  >
                    <img
                      className="mx-auto max-h-52 w-auto max-w-full object-contain"
                      src={screenshot.src}
                      alt={screenshot.alt}
                      width={screenshot.width}
                      height={screenshot.height}
                    />
                  </button>
                  <p className="text-xs text-muted-foreground">
                    {screenshot.caption}. Use the Fide details above.
                  </p>
                  <Dialog open={zoom} onOpenChange={setZoom}>
                    <DialogPopup className="max-w-3xl">
                      <DialogTitle>{screenshot.caption}</DialogTitle>
                      <img
                        src={screenshot.src}
                        alt={screenshot.alt}
                        className="mx-auto max-h-[75vh] max-w-full object-contain"
                      />
                    </DialogPopup>
                  </Dialog>
                </>
              )}
            </div>
            {guide.note && (
              <div className="p-4 text-xs leading-relaxed text-muted-foreground">{guide.note}</div>
            )}
          </div>
        </>
      )}
      {method === "Prompt" && (
        <div className="text-sm">
          Send this prompt to your assistant.{copy(commands.prompt, "Copy prompt")}
        </div>
      )}
      {method === "MCP URL" && (
        <div className="text-sm">
          Add a Streamable HTTP server with OAuth, then sign in to {workspace}.
          {copy(endpoint, "Copy MCP URL")}
        </div>
      )}
      {method === "Command" && (
        <div className="text-sm">
          Run this in your terminal to install the server globally for the assistants you choose.
          {copy(commands.install, "Copy command")}
        </div>
      )}
      <FullAccessDialog
        open={pending !== null}
        workspaceName={workspace}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (pending) void copyText(pending);
          setPending(null);
        }}
      />
    </>
  );
}
function FullAccessDialog({
  open,
  workspaceName,
  onCancel,
  onConfirm,
}: {
  readonly open: boolean;
  readonly workspaceName: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Copy setup for Full access?</AlertDialogTitle>
          <AlertDialogDescription>
            Full access includes every app you can use in {workspaceName}, including apps shared
            with you later. Choose this workspace when signing in.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button onClick={onConfirm}>Copy</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
