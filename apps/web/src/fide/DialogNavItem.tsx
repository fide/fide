import type { ReactNode } from "react";

export function DialogNavItem({
  active,
  icon,
  label,
  onSelect,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className="flex min-h-8 cursor-pointer items-center gap-3 rounded-lg px-3 text-start font-medium text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-foreground/[0.07] aria-[current=page]:text-info"
      onClick={onSelect}
    >
      <span className="shrink-0 [&>svg]:size-3.5">{icon}</span>
      {label}
    </button>
  );
}
