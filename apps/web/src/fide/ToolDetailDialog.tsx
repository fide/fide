import type { ReactNode } from "react";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
} from "~/components/ui/dialog";

// Leave a visible edge of the Settings modal behind the detail dialog.
const toolDetailDialogSize =
  "h-[calc(100dvh-2rem)] max-h-[56rem] max-w-[76rem] overflow-hidden sm:h-[calc(100dvh-5rem)] sm:w-[calc(100dvw-5rem)] lg:h-[calc(100dvh-7rem)] lg:w-[calc(100dvw-7rem)]";

export function ToolDetailPopup({
  compact = false,
  children,
}: {
  /** Fits its content instead of filling the window. */
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <DialogPopup
      bottomStickOnMobile={false}
      showCloseButton={false}
      className={compact ? "max-w-xl overflow-hidden" : toolDetailDialogSize}
    >
      {children}
    </DialogPopup>
  );
}

export function ToolDetailDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className={toolDetailDialogSize}>
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>{children}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
