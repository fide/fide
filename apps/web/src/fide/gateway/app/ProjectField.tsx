import { ProjectFavicon, type ProjectFaviconProject } from "~/components/ProjectFavicon";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "~/components/ui/combobox";
import { Label } from "~/components/ui/label";
import { SelectButton } from "~/components/ui/select";

type Item = {
  id: string;
  name: string;
  label: string;
  project: ProjectFaviconProject & { title: string };
};

/** A searchable project field. Search matches the project and its environment. */
export function ProjectField<T extends Item>({
  items,
  current,
  disabled,
  onSelect,
}: {
  items: readonly T[];
  current: T;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="new-app-project">Start the thread in</Label>
      <Combobox
        items={items}
        value={current}
        itemToStringLabel={(item) => item.name}
        itemToStringValue={(item) => item.id}
        isItemEqualToValue={(a, b) => a.id === b.id}
        onValueChange={(item) => {
          if (item) onSelect(item.id);
        }}
        disabled={disabled}
        autoHighlight
      >
        <ComboboxTrigger id="new-app-project" render={<SelectButton className="w-full" />}>
          <ProjectRow item={current} />
        </ComboboxTrigger>
        <ComboboxPopup className="flex w-(--anchor-width) flex-col">
          <ComboboxSearchInput aria-label="Search projects" placeholder="Search projects…" />
          <ComboboxEmpty>No matching projects</ComboboxEmpty>
          <ComboboxList scrollAreaClassName="max-h-64">
            {(item: T) => (
              <ComboboxItem key={item.id} value={item}>
                <ProjectRow item={item} />
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </div>
  );
}

function ProjectRow({ item }: { item: Item }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <ProjectFavicon project={item.project} className="size-4 shrink-0" />
      <span className="truncate">{item.project.title}</span>
      <span className="ms-auto max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
        {item.label}
      </span>
    </span>
  );
}
