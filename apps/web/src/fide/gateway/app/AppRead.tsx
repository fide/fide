import { ToolsLoading } from "../../ToolsLoading";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, type AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { formatGatewayErrorSummary } from "../gatewayApps.logic";
import type { GatewayResult } from "../gatewayClient";

export interface AppRef {
  workspace: string;
  app: string;
}

// The dialog keys each read by workspace, app, section and the selected resource.
// Keep source files and skill documents only for the lifetime of the open view.
export function AppRead<T>({
  load,
  children,
}: {
  load: (signal: AbortSignal) => Promise<GatewayResult<T>>;
  children: (data: T) => ReactNode;
}) {
  const [atom] = useState(() => Atom.make(Effect.promise(load)));
  return <AppQuery atom={atom}>{children}</AppQuery>;
}

export function AppQuery<T>({
  atom,
  pending = <ToolsLoading label="Loading app details" />,
  children,
}: {
  pending?: ReactNode;
  atom: Atom.Atom<AsyncResult.AsyncResult<GatewayResult<T>>>;
  children: (data: T) => ReactNode;
}) {
  const result = useAtomValue(atom);
  const retry = useAtomRefresh(atom);
  if (result._tag === "Failure") throw result.cause;
  if (result._tag !== "Success" || (result.waiting && !result.value.ok)) return pending;
  if (!result.value.ok)
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
      >
        <p className="text-sm text-destructive">{formatGatewayErrorSummary(result.value.error)}</p>
        <Button size="sm" variant="outline" onClick={retry}>
          Retry
        </Button>
      </div>
    );
  return children(result.value.data);
}

export function CodeBlock({ text }: { text: string }) {
  return (
    <pre className="max-h-[26rem] overflow-auto rounded-lg border bg-muted/20 p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere">
      {text}
    </pre>
  );
}

export function JsonDetails({ label, value }: { label: string; value: unknown }) {
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
        {label}
      </summary>
      <CodeBlock text={JSON.stringify(value, null, 2)} />
    </details>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}
