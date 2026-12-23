import { ChevronDownIcon, PencilIcon, StoreIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";

export function AddAppMenu({
  onScratch,
  onMcpServer,
  onCatalog,
}: {
  readonly onScratch: () => void;
  readonly onMcpServer: () => void;
  readonly onCatalog: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger render={<Button size="sm" />}>
        Add app
        <ChevronDownIcon className="size-3.5" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <MenuGroup>
          <MenuGroupLabel>Create your own</MenuGroupLabel>
          <Choice
            icon={<PencilIcon aria-hidden className="size-4" />}
            title="From scratch"
            description="Describe it and your agent builds it"
            onClick={onScratch}
          />
          <Choice
            icon={<McpIcon />}
            title="From an MCP server"
            description="Turn a remote MCP server into an app"
            onClick={onMcpServer}
          />
        </MenuGroup>
        <MenuSeparator />
        <Choice
          icon={<StoreIcon aria-hidden className="size-4" />}
          title="Browse app catalog"
          description="Gmail, Notion, Linear and more, ready to add"
          onClick={onCatalog}
        />
      </MenuPopup>
    </Menu>
  );
}

function Choice({
  icon,
  title,
  description,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly onClick: () => void;
}) {
  return (
    <MenuItem onClick={onClick}>
      <span className="flex min-w-0 items-start gap-3 py-1.5">
        <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">{title}</span>
          <span className="text-xs text-muted-foreground">{description}</span>
        </span>
      </span>
    </MenuItem>
  );
}

function McpIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 195 195"
      fill="none"
      stroke="currentColor"
      strokeWidth="14"
      strokeLinecap="round"
      className="size-4"
    >
      <path d="M25 97.85 92.88 29.97a24 24 0 0 1 33.94 33.94l-51.26 51.27" />
      <path d="m76.27 114.47 50.55-50.56a24 24 0 0 1 33.95 0l.35.36a24 24 0 0 1 0 33.94L99.72 159.6a8 8 0 0 0 0 11.31l12.61 12.61" />
      <path d="M109.85 46.94 59.65 97.15a24 24 0 0 0 33.94 33.94l50.2-50.21" />
    </svg>
  );
}
