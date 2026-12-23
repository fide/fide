import { CopyIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { CodeBlock } from "../AppRead";

export function CopyButton({ code, label, text }: { code: string; label: string; text?: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(code);
          toastManager.add({ type: "success", title: "Copied to clipboard" });
        } catch {
          toastManager.add({ type: "error", title: "Could not copy to clipboard" });
        }
      }}
    >
      <CopyIcon />
      {text}
    </Button>
  );
}
export function Code({ code, copyLabel }: { code: string; copyLabel?: string }) {
  return (
    <div className="min-w-0">
      {copyLabel && (
        <div className="flex justify-end">
          <CopyButton label={copyLabel} code={code} />
        </div>
      )}
      <CodeBlock text={code} />
    </div>
  );
}
