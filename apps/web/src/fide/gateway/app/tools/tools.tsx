import { useToolsFilter } from "../../../ToolsFilters";
// Adapted from Executor’s dashboard. See ../LICENSE.
import { useDeferredValue, type ReactNode, useState } from "react";
import { PanelLeft, ChevronRight, Trash2, Pencil, CodeXml, Eye } from "lucide-react";
import { Skeleton } from "~/components/ui/skeleton";
import { ToolsLoading } from "../../../ToolsLoading";
import { Input } from "~/components/ui/input";
import { renderAppMarkdown } from "../appMarkdown";
import type { GatewayToolSummary, GatewayToolIndex } from "../../gatewaySchemas";
import { Empty } from "../AppRead";
import { AppSectionHeader, AppSectionTitle } from "./app-section-header";
import { CopyButton } from "./code";
import { humanize } from "./tool-schema";

import { Button } from "~/components/ui/button";

import { cn } from "~/lib/utils";

type ToolSummary = Omit<GatewayToolSummary, "app" | "version">;
type ToolRouter = GatewayToolIndex["routers"][number];
const browserGrid =
  "grid min-h-0 flex-1 grid-cols-[clamp(14rem,35%,17rem)_minmax(0,1fr)] overflow-hidden @max-[590px]:grid-cols-1";

export function ToolBrowserLoading() {
  return (
    <ToolsLoading label="Loading tools">
      <div className="@container flex min-h-0 flex-1">
        <div className={browserGrid} aria-hidden>
          <div className="bg-muted/15 @max-[590px]:hidden">
            <AppSectionHeader>
              <AppSectionTitle>Tools</AppSectionTitle>
            </AppSectionHeader>
            <div className="border-b p-2">
              <Skeleton className="h-7 w-full" />
            </div>
            <div className="space-y-5 p-4">
              <Skeleton className="h-3 w-3/4" />
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
          <div className="min-w-0 border-l @max-[590px]:border-0">
            <AppSectionHeader>
              <Skeleton className="h-3 w-36" />
            </AppSectionHeader>
            <div className="space-y-5 px-4 pt-5">
              <div className="flex items-center gap-3.5">
                <Skeleton shape="card" className="size-10" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-5 w-1/3" />
                  <Skeleton className="h-3 w-1/4" />
                </div>
              </div>
              <Skeleton className="h-3 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        </div>
      </div>
    </ToolsLoading>
  );
}

export function ToolBrowser<Tool extends ToolSummary>({
  items: tools,
  routers: routerList,
  filterKey,
  empty,
  children,
}: {
  items: readonly Tool[];
  routers: readonly ToolRouter[];
  filterKey: "appToolSearch" | `toolSearch:${string}`;
  empty: string;
  children: (tool: Tool) => ReactNode;
}) {
  const [search, setSearch] = useToolsFilter(filterKey, "");
  const deferredSearch = useDeferredValue(search);
  const [listOpen, setListOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const routers = new Map(routerList.map((router) => [router.path, router]));
  const filtered = tools.filter((tool) =>
    [tool.name, tool.title, tool.description].some((value) =>
      value?.toLowerCase().includes(deferredSearch.toLowerCase()),
    ),
  );
  const [selected, onSelect] = useState(filtered[0]?.name);
  const tree = buildTree(filtered, routers);
  const { leafLabels } = treeIndex(buildTree(tools, routers));
  const groups = groupKeys(tree);
  const current = tools.find((tool) => tool.name === selected) ?? filtered[0];
  const listToggle = (
    <Button
      variant="ghost"
      size="icon-sm"
      className="-ml-2 hidden shrink-0 @max-[590px]:inline-flex"
      aria-label={listOpen ? "Hide tools list" : `Show all ${tools.length} tools`}
      aria-expanded={listOpen}
      aria-controls="tools-list-panel"
      onClick={() => setListOpen((open) => !open)}
    >
      <PanelLeft size={18} aria-hidden />
    </Button>
  );
  const allCollapsed = groups.length > 0 && groups.every((key) => collapsed.has(key));
  const list = (toggle?: ReactNode) => (
    <>
      <AppSectionHeader>
        {toggle}
        <AppSectionTitle className="flex-1">Tools</AppSectionTitle>
        <span className="font-normal tabular-nums text-muted-foreground">
          {filtered.length}
          {deferredSearch ? ` / ${tools.length}` : ""}
        </span>
        {groups.length > 0 && !deferredSearch && (
          <Button
            variant="ghost"
            size="xs"
            className="-mr-2"
            onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(groups))}
          >
            {allCollapsed ? "Expand all" : "Collapse all"}
          </Button>
        )}
      </AppSectionHeader>
      <div className="shrink-0 border-b p-2">
        <Input
          type="search"
          aria-label="Search tools"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search tools…"
        />
      </div>
      <nav aria-label="Tools" className="min-h-0 flex-1 overflow-auto p-2">
        {filtered.length === 0 ? (
          <Empty>No matching tools. Try another name.</Empty>
        ) : (
          <ToolTree
            nodes={tree}
            depth={0}
            current={current?.name}
            collapsed={deferredSearch ? new Set() : collapsed}
            onToggle={(key) =>
              setCollapsed((previous) => {
                const next = new Set(previous);
                if (!next.delete(key)) next.add(key);
                return next;
              })
            }
            onSelect={(name) => {
              setListOpen(false);
              onSelect(name);
            }}
          />
        )}
      </nav>
    </>
  );
  return (
    <div
      className="@container relative flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key === "Escape" && listOpen) {
          event.stopPropagation();
          setListOpen(false);
        }
      }}
    >
      {tools.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <div className={browserGrid}>
          <aside className="flex min-h-0 flex-col bg-muted/15 @max-[590px]:hidden">{list()}</aside>
          {listOpen && (
            <div
              id="tools-list-panel"
              className="absolute inset-0 z-30 hidden min-h-0 flex-col bg-background @max-[590px]:flex"
            >
              {list(listToggle)}
            </div>
          )}
          <div className="flex min-h-0 min-w-0 flex-col border-l @max-[590px]:border-0">
            {current ? (
              <>
                <AppSectionHeader>
                  {listToggle}
                  <AppSectionTitle className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
                    {current.name}
                  </AppSectionTitle>
                  <CopyButton code={current.name} label="Copy tool name" text="Copy name" />
                </AppSectionHeader>
                <div key={current.name} className="min-h-0 flex-1 overflow-auto px-4 pt-5 pb-10">
                  <div className="max-w-3xl">
                    <ToolHeading tool={current} label={leafLabels.get(current.name)} />
                    {!sameText(
                      current.description,
                      toolTitle(current, leafLabels.get(current.name)),
                    ) && <ToolDescription description={current.description} />}
                    {children(current)}
                  </div>
                </div>
              </>
            ) : (
              <>
                <AppSectionHeader>
                  {listToggle}
                  <AppSectionTitle>Tools</AppSectionTitle>
                </AppSectionHeader>
                <Empty>No matching tools. Try another name.</Empty>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
function ToolDescription({ description }: { readonly description: string }) {
  const [expanded, setExpanded] = useState(false);
  const text = description || "This tool does not include a description.";
  const long = text.length > 360 || text.split(/\r?\n/).length > 6;
  return (
    <div className="text-muted-foreground text-sm leading-relaxed mt-5 wrap-anywhere [&_p]:[margin:0_0_9px] [&_p:last-child]:mb-0 [&_ul]:[margin:6px_0_9px_18px] [&_ol]:[margin:6px_0_9px_18px] [&_code]:font-mono [&_code]:text-2xs [&_a]:underline [&_a]:underline-offset-2 [&_h1]:text-foreground [&_h1]:text-sm [&_h1]:font-semibold [&_h1]:[margin:10px_0_5px] [&_h2]:text-foreground [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:[margin:10px_0_5px] [&_h3]:text-foreground [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:[margin:10px_0_5px]">
      <div
        className={cn(
          long &&
            !expanded &&
            "relative max-h-28 overflow-hidden after:absolute after:inset-x-0 after:bottom-0 after:h-8 after:bg-linear-to-b after:from-transparent after:to-background after:pointer-events-none",
        )}
      >
        {renderAppMarkdown(text)}
      </div>
      {long && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mt-1.5 h-auto relative z-1"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      )}
    </div>
  );
}

type ToolNode =
  | {
      readonly kind: "group";
      readonly key: string;
      readonly label: string;
      readonly description: string | undefined;
      readonly children: readonly ToolNode[];
      readonly size: number;
    }
  | { readonly kind: "tool"; readonly tool: ToolSummary; readonly label: string };

interface Entry {
  readonly tool: ToolSummary;
  readonly segments: readonly string[];
}

type Routers = ReadonlyMap<string, ToolRouter>;

function buildTree(tools: readonly ToolSummary[], routers: Routers): readonly ToolNode[] {
  return nest(
    tools.map((tool) => ({ tool, segments: tool.name.split(".") })),
    "",
    "",
    "",
    routers,
  );
}

const underscorePrefix = (segment: string) => {
  const at = segment.indexOf("_");
  return at > 0 && at < segment.length - 1 ? segment.slice(0, at) : undefined;
};

const withoutGroupPrefix = (entry: Entry, group: string): Entry => {
  const [only, ...rest] = entry.segments;
  if (only === undefined || rest.length > 0) return entry;
  const prefix = underscorePrefix(only);
  return prefix !== undefined && prefix.toLowerCase() === group.toLowerCase()
    ? { tool: entry.tool, segments: [only.slice(prefix.length + 1)] }
    : entry;
};

function nest(
  nested: readonly Entry[],
  parent: string,
  parentGroup: string,
  path: string | undefined,
  routers: Routers,
): readonly ToolNode[] {
  const entries =
    parentGroup === "" ? nested : nested.map((e) => withoutGroupPrefix(e, parentGroup));
  const shared = new Map<string, number>();
  for (const entry of entries) {
    const prefix = entry.segments.length === 1 ? underscorePrefix(entry.segments[0]!) : undefined;
    if (prefix !== undefined) shared.set(prefix, (shared.get(prefix) ?? 0) + 1);
  }
  const order: Array<
    { readonly group: string; readonly router: boolean } | { readonly entry: Entry }
  > = [];
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const [head = "", ...rest] = entry.segments;
    const prefix = rest.length === 0 ? underscorePrefix(head) : undefined;
    const split =
      rest.length > 0
        ? { group: head, segments: rest, router: true }
        : prefix !== undefined && (shared.get(prefix) ?? 0) > 1
          ? { group: prefix, segments: [head.slice(prefix.length + 1)], router: false }
          : undefined;
    if (split === undefined) {
      order.push({ entry });
      continue;
    }
    const members = groups.get(split.group);
    if (members === undefined) {
      groups.set(split.group, [{ tool: entry.tool, segments: split.segments }]);
      order.push({ group: split.group, router: split.router });
    } else members.push({ tool: entry.tool, segments: split.segments });
  }
  return order.map((item): ToolNode => {
    if ("entry" in item)
      return { kind: "tool", tool: item.entry.tool, label: humanize(item.entry.segments[0]!) };
    const members = groups.get(item.group) ?? [];
    const key = parent === "" ? item.group : `${parent}/${item.group}`;
    const routerPath =
      item.router && path !== undefined
        ? path === ""
          ? item.group
          : `${path}.${item.group}`
        : undefined;
    const router = routerPath === undefined ? undefined : routers.get(routerPath);
    return {
      kind: "group",
      key,
      label: router?.title ?? humanize(item.group),
      description: router?.description,
      children: nest(members, key, item.group, routerPath, routers),
      size: members.length,
    };
  });
}

function groupKeys(nodes: readonly ToolNode[]): readonly string[] {
  return nodes.flatMap((node) =>
    node.kind === "group" ? [node.key, ...groupKeys(node.children)] : [],
  );
}

function treeIndex(nodes: readonly ToolNode[]) {
  const leafLabels = new Map<string, string>();
  const walk = (level: readonly ToolNode[]) => {
    for (const node of level) {
      if (node.kind === "group") walk(node.children);
      else leafLabels.set(node.tool.name, node.label);
    }
  };
  walk(nodes);
  return { leafLabels };
}

function ToolTree({
  nodes,
  depth,
  current,
  collapsed,
  onToggle,
  onSelect,
}: {
  readonly nodes: readonly ToolNode[];
  readonly depth: number;
  readonly current: string | undefined;
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  readonly onSelect: (tool: string) => void;
}) {
  return (
    <ul className={cn("space-y-px", depth > 0 && "ml-[15px] border-l pl-1.5")}>
      {nodes.map((node) =>
        node.kind === "group" ? (
          <li key={`group:${node.key}`}>
            <button
              type="button"
              aria-expanded={!collapsed.has(node.key)}
              onClick={() => onToggle(node.key)}
              className="flex min-h-7.5 w-full items-center gap-1.5 rounded-md px-2 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-ring @max-[590px]:min-h-11"
            >
              <ChevronRight
                size={14}
                className={cn(
                  "shrink-0 text-muted-foreground transition-transform",
                  !collapsed.has(node.key) && "rotate-90",
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{node.label}</span>
              <span className="text-2xs font-normal tabular-nums text-muted-foreground">
                {node.size}
              </span>
            </button>
            {node.description !== undefined && !collapsed.has(node.key) && (
              <p className="mb-1 ml-[22px] line-clamp-2 pr-2 text-xs leading-normal text-muted-foreground">
                {node.description}
              </p>
            )}
            {!collapsed.has(node.key) && (
              <ToolTree
                nodes={node.children}
                depth={depth + 1}
                current={current}
                collapsed={collapsed}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            )}
          </li>
        ) : (
          <li key={`tool:${node.tool.name}`}>
            <button
              type="button"

              aria-label={node.tool.name}
              aria-pressed={current === node.tool.name}
              onClick={() => onSelect(node.tool.name)}
              className={cn(
                "flex min-h-7.5 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-ring @max-[590px]:min-h-11",
                current === node.tool.name && "bg-muted font-medium text-foreground",
              )}
            >
              <EffectIcon
                effect={toolEffect(node.tool)}
                size={14}
                strokeWidth={1.7}
                className="shrink-0 opacity-70"
                aria-hidden
              />
              <span className="truncate">{node.label}</span>
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

type Effect = "read" | "change" | "delete" | "unknown";

function toolEffect(tool: ToolSummary): Effect {
  const readOnly = tool.readOnly ?? tool.annotations?.readOnlyHint;
  if (readOnly === true) return "read";
  if (tool.annotations?.destructiveHint === true) return "delete";
  return readOnly === false ? "change" : "unknown";
}

function EffectIcon({ effect, ...props }: { effect: Effect } & React.ComponentProps<typeof Eye>) {
  switch (effect) {
    case "read":
      return <Eye {...props} />;
    case "delete":
      return <Trash2 {...props} />;
    case "change":
      return <Pencil {...props} />;
    case "unknown":
      return <CodeXml {...props} />;
  }
}
const effects: Record<Effect, { readonly label?: string; readonly badge?: string }> = {
  read: { label: "Only reads data", badge: "bg-primary/10 text-primary" },
  change: { label: "Makes changes", badge: "bg-warning/10 text-warning" },
  delete: { label: "Can delete data", badge: "bg-destructive/10 text-destructive" },
  unknown: {},
};

const sameText = (a: string, b: string) =>
  a
    .trim()
    .replace(/[.\s]+$/, "")
    .toLowerCase() === b.trim().toLowerCase();

const toolTitle = (tool: ToolSummary, label: string | undefined) =>
  tool.title ?? tool.annotations?.title ?? label ?? humanize(tool.name);

function ToolHeading({
  tool,
  label,
}: {
  readonly tool: ToolSummary;
  readonly label: string | undefined;
}) {
  const kind = toolEffect(tool);
  const effect = effects[kind];
  return (
    <div className="flex items-start gap-3.5">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-muted/40 text-muted-foreground">
        <EffectIcon effect={kind} size={19} strokeWidth={1.7} aria-hidden />
      </span>
      <div className="min-w-0">
        <h2 className="text-xl font-semibold tracking-tight wrap-anywhere">
          {toolTitle(tool, label)}
        </h2>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <code className="font-mono text-xs text-muted-foreground wrap-anywhere">{tool.name}</code>
          {effect.label !== undefined && (
            <span className={cn("rounded-md px-1.5 py-0.5 text-2xs font-medium", effect.badge)}>
              {effect.label}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
