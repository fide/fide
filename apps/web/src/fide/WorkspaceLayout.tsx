import type { ComponentProps, ReactNode } from "react";
import { InlineButton } from "~/components/ui/button";

export function WorkspaceAction({ children, ...props }: ComponentProps<typeof InlineButton>) {
  return (
    <InlineButton touchTarget="padded" {...props}>
      <span className="text-info">{children}</span>
    </InlineButton>
  );
}

export function SettingsSection({
  title,
  headerAction,
  children,
}: {
  readonly title: string;
  readonly headerAction?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="wrap-anywhere">
      <div className="flex min-h-8 items-center justify-between gap-3 border-b border-foreground/8 pb-4">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        {headerAction}
      </div>
      <div className="divide-y divide-foreground/8">{children}</div>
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
}) {
  return (
    <div className="@container/row py-5 text-sm">
      <div className="grid items-center gap-2 @min-[30rem]/row:grid-cols-[32%_minmax(0,1fr)] @min-[30rem]/row:gap-5">
        <div className="min-w-0 space-y-1">
          <h3 className="font-medium">{title}</h3>
          {description ? (
            <p className="text-xs leading-normal text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {control ? <div className="min-w-0">{control}</div> : null}
      </div>
      {error ? (
        <p role="alert" className="pt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
