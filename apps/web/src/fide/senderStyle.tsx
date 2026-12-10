import type { FideMessageSender } from "@t3tools/contracts";

import { cn } from "~/lib/utils";

interface SenderPalette {
  readonly text: string;
  readonly solidBubble: string;
  readonly pendingBubble: string;
}

const SENDER_PALETTE: ReadonlyArray<SenderPalette> = [
  {
    text: "text-fuchsia-600 dark:text-fuchsia-300",
    solidBubble: "bg-fuchsia-500/12 dark:bg-fuchsia-400/14",
    pendingBubble: "border border-dashed border-fuchsia-500/50 bg-transparent",
  },
  {
    text: "text-sky-600 dark:text-sky-300",
    solidBubble: "bg-sky-500/12 dark:bg-sky-400/14",
    pendingBubble: "border border-dashed border-sky-500/50 bg-transparent",
  },
  {
    text: "text-emerald-600 dark:text-emerald-300",
    solidBubble: "bg-emerald-500/12 dark:bg-emerald-400/14",
    pendingBubble: "border border-dashed border-emerald-500/50 bg-transparent",
  },
  {
    text: "text-amber-700 dark:text-amber-300",
    solidBubble: "bg-amber-500/14 dark:bg-amber-400/14",
    pendingBubble: "border border-dashed border-amber-500/50 bg-transparent",
  },
  {
    text: "text-violet-600 dark:text-violet-300",
    solidBubble: "bg-violet-500/12 dark:bg-violet-400/14",
    pendingBubble: "border border-dashed border-violet-500/50 bg-transparent",
  },
  {
    text: "text-rose-600 dark:text-rose-300",
    solidBubble: "bg-rose-500/12 dark:bg-rose-400/14",
    pendingBubble: "border border-dashed border-rose-500/50 bg-transparent",
  },
];

function senderPaletteIndex(sender: FideMessageSender): number {
  const key = sender.userId ?? `name:${sender.name.trim().toLowerCase()}`;
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % SENDER_PALETTE.length;
}

export function fideSenderPalette(sender: FideMessageSender): SenderPalette {
  return SENDER_PALETTE[senderPaletteIndex(sender)]!;
}

export function fideSenderBubbleClassName(sender: FideMessageSender, pending: boolean): string {
  const palette = fideSenderPalette(sender);
  return pending ? palette.pendingBubble : palette.solidBubble;
}

export function FideSenderName({
  sender,
  suffix,
  className,
}: {
  readonly sender: FideMessageSender;
  readonly suffix?: string | undefined;
  readonly className?: string | undefined;
}) {
  const palette = fideSenderPalette(sender);
  return (
    <p className={cn("me-1 text-2xs", palette.text, className)}>
      {sender.name}
      {suffix ? ` · ${suffix}` : null}
    </p>
  );
}
