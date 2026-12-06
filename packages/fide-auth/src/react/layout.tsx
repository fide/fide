import type { ReactNode } from "react";

// Layout shadcn has no component for. Settings rows switch from stacked to two columns at the
// row's own width, so they fit narrow dialogs and wide host pages alike.

export function SettingsSection({
  title,
  headerAction,
  children,
  id,
}: {
  readonly title: string;
  readonly headerAction?: ReactNode;
  readonly children: ReactNode;
  readonly id?: string;
}): ReactNode {
  return (
    <section id={id} className="space-y-2.5">
      <div className="flex min-h-7 items-center justify-between gap-4 px-3 sm:px-4">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        {headerAction ? <div className="flex items-center">{headerAction}</div> : null}
      </div>
      <div className="rounded-xl border border-border/60 bg-card/40 text-foreground shadow-xs/5 *:not-first:border-t *:not-first:border-border/50 [&>[data-slot=settings-row]]:rounded-none">
        {children}
      </div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  error,
  control,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly error?: string | null;
  readonly control?: ReactNode;
}): ReactNode {
  return (
    <div className="@container/settings-row px-3 py-3 sm:px-4">
      <div className="flex flex-col gap-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/settings-row:items-center @min-[32rem]/settings-row:gap-8">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-medium text-foreground">{title}</h3>
          {description ? (
            <p className="max-w-2xl text-xs leading-normal text-pretty text-muted-foreground">
              {description}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="pt-0.5 text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        {control ? (
          <div className="flex w-full min-w-0 shrink-0 items-center gap-2 @min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:justify-end">
            {control}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function PoweredByFide(): ReactNode {
  return (
    <a
      href="https://fide.work"
      target="_blank"
      rel="noreferrer noopener"
      className="block text-center text-xs text-muted-foreground hover:text-foreground"
    >
      Powered by Fide
    </a>
  );
}
