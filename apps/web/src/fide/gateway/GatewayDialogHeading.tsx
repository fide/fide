import {
  Combobox,
  ComboboxTrigger,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxList,
  ComboboxItem,
  ComboboxEmpty,
} from "~/components/ui/combobox";
import { ChevronDownIcon, PackageIcon, PlugIcon, StoreIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import type { ReactNode } from "react";
import { AppRouteModalClose } from "~/components/AppRouteModal";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "~/components/WorkspaceBreadcrumb";
import { DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { FideWorkspaceSelector } from "../FideAccountMenu";

const sidebarIcons = {
  App: PackageIcon,
  "App catalog": StoreIcon,
  "Workspace server": PlugIcon,
};

export function GatewayDialogSidebar({
  name,
  beforeLeaveWorkspace,
  onClose,
  busy,
  children,
}: {
  name: keyof typeof sidebarIcons;
  beforeLeaveWorkspace?: () => Promise<boolean>;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const Icon = sidebarIcons[name];
  return (
    <div className="flex shrink-0 flex-col overflow-y-auto bg-foreground/[0.025] max-md:max-h-[36%] md:w-[220px] md:border-e">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Icon aria-hidden className="size-5 shrink-0" />
        <DialogTitle className="min-w-0">
          <span className="block truncate text-lg font-semibold">{name}</span>
        </DialogTitle>
      </div>
      <DialogDescription className="sr-only">
        Switching workspaces closes this dialog.
      </DialogDescription>
      <div className="flex-1 py-3 max-md:shrink-0 max-md:basis-auto md:min-h-0 md:overflow-y-auto">
        {children}
      </div>
      <footer className="mt-auto flex h-12 shrink-0 items-center border-t px-3">
        <FideWorkspaceSelector
          beforeLeaveWorkspace={beforeLeaveWorkspace}
          fullWidth
          disabled={busy ?? false}
          onLeaveWorkspace={onClose}
        />
      </footer>
    </div>
  );
}

export function GatewayDialogHeading({
  kind,
  picker,
  section,
  detail,
  actions,
  busy,
}: {
  picker?: ReactNode;
  kind: keyof typeof sidebarIcons;
  section: string;
  detail?: { name: string; onBack: () => void } | undefined;
  actions?: ReactNode;
  busy?: boolean;
}) {
  return (
    <header className="@container/heading flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 border-b ps-5 pe-2">
      <WorkspaceBreadcrumb ariaLabel={`${kind} breadcrumb`} className="flex-1">
        <WorkspaceBreadcrumbItem className={picker ? "shrink" : "shrink-0"}>
          {picker ?? <WorkspaceBreadcrumbText>{kind}</WorkspaceBreadcrumbText>}
        </WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current={!detail} className="shrink-0">
          {detail ? (
            <button
              type="button"
              className="cursor-pointer hover:text-foreground hover:underline"
              onClick={detail.onBack}
            >
              {section}
            </button>
          ) : (
            section
          )}
        </WorkspaceBreadcrumbItem>
        {detail && (
          <>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <WorkspaceBreadcrumbText>{detail.name}</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </>
        )}
      </WorkspaceBreadcrumb>
      {actions && (
        <div className="ms-auto flex shrink-0 items-center @max-[34rem]/heading:order-last @max-[34rem]/heading:w-full @max-[34rem]/heading:justify-end @max-[34rem]/heading:pb-2">
          {actions}
        </div>
      )}
      <div className="flex h-11 shrink-0 items-center">{!busy && <AppRouteModalClose />}</div>
    </header>
  );
}

export function ToolPicker<Item extends { id: string | null; name: string }>({
  kind,
  items,
  current,
  renderIcon,
  disabled = false,
  onSelect,
}: {
  kind: "app" | "server" | "skill";
  items: Item[];
  current: Item;
  renderIcon: (item: Item) => ReactNode;
  disabled?: boolean;
  onSelect: (item: Item) => void;
}) {
  const label = (item: Item) => (
    <>
      {renderIcon(item)}
      <span className="truncate">{item.name}</span>
    </>
  );
  return (
    <Combobox
      items={items}
      value={current}
      itemToStringLabel={(item) => item.name}
      itemToStringValue={(item) => item.id ?? ""}
      isItemEqualToValue={(a, b) => a.id === b.id}
      onValueChange={(item) => {
        if (item && item.id !== current.id) onSelect(item);
      }}
      disabled={disabled}
      autoHighlight
    >
      <ComboboxTrigger
        aria-label={`Switch ${kind}, current ${kind} ${current.name}`}
        render={<Button variant="ghost" size="sm" className="min-w-0 max-w-full" />}
      >
        {label(current)}
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
      </ComboboxTrigger>
      <ComboboxPopup className="flex w-64 flex-col">
        <ComboboxSearchInput placeholder={`Search ${kind}s…`} />
        <ComboboxEmpty>No matching {kind}s</ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-64">
          {(item: Item) => (
            <ComboboxItem key={item.id} value={item}>
              {label(item)}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
