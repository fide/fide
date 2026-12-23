import { useState, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Empty } from "./app/AppRead";

// Each community card fetches its own icon, so reveal the catalog in pages.
const pageSize = 30;

export function CatalogGrid<Item>({
  items,
  empty,
  children,
}: {
  items: readonly Item[];
  empty: string;
  children: (item: Item) => ReactNode;
}) {
  const [limit, setLimit] = useState(pageSize);
  if (!items.length) return <Empty>{empty}</Empty>;
  return (
    <>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-3">
        {items.slice(0, limit).map(children)}
      </div>
      {items.length > limit && (
        <div className="mt-4 flex justify-center">
          <Button size="sm" variant="outline" onClick={() => setLimit(limit + pageSize)}>
            Show more
          </Button>
        </div>
      )}
    </>
  );
}

export function CatalogCard({
  icon,
  name,
  detail,
  description,
  onSelect,
}: {
  icon: ReactNode;
  name: string;
  detail: string | undefined;
  description: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border p-4 text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={onSelect}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{name}</span>
        {detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
        <span className="mt-1.5 line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
          {description}
        </span>
      </span>
    </button>
  );
}
