import type { ReactNode } from "react";

import { Label } from "~/components/ui/label";

/** A labelled form control, shared by Fide forms. */
export function FideField({
  id,
  label,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
