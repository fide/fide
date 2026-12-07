import { ChevronRightIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Badge } from "~/components/ui/badge";
import { Switch } from "~/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import {
  skillSupportsDisabling,
  type SkillProviderRef,
  type SkillRow,
} from "./toolsSettings.logic";

export interface SkillListRow {
  readonly row: SkillRow;
  /** The skill is off here, by this scope's settings. */
  readonly disabled: boolean;
  /** The project switch differs from the environment's. */
  readonly overridden: boolean;
}

interface RowHandlers {
  readonly canWrite: boolean;
  readonly enabledProviders: ReadonlyArray<SkillProviderRef>;
  readonly showAgentExceptions?: boolean | undefined;
  readonly showKindBadge?: boolean | undefined;
  readonly showSwitches?: boolean | undefined;
  readonly onToggle: (rows: ReadonlyArray<SkillRow>, enabled: boolean) => void;
  readonly onInspect?: ((row: SkillRow) => void) | undefined;
}

function SkillAgentsExceptionChip({
  providers,
  enabledProviders,
}: {
  readonly providers: ReadonlyArray<SkillProviderRef>;
  readonly enabledProviders: ReadonlyArray<SkillProviderRef>;
}) {
  if (providers.length === 0 || enabledProviders.length <= 1) return null;
  const loadedIds = new Set(providers.map((provider) => provider.instanceId));
  const missing = enabledProviders.filter((provider) => !loadedIds.has(provider.instanceId));
  if (missing.length === 0) return null;
  const loadedNames = providers.map((provider) => provider.displayName).join(", ");
  const missingNames = missing.map((provider) => provider.displayName).join(", ");
  const single = providers[0];
  const label =
    providers.length === 1 && single !== undefined ? `${single.displayName} only` : loadedNames;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="hidden max-w-44 shrink-0 items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 text-xs text-muted-foreground sm:inline-flex" />
        }
      >
        <span className="inline-flex shrink-0 items-center gap-1">
          {providers.map((provider) => (
            <ProviderInstanceIcon
              key={provider.instanceId}
              driverKind={provider.driver}
              displayName={provider.displayName}
              accentColor={provider.accentColor}
              acpRegistryIconUrl={provider.iconUrl}
              size="compact"
              showBadge={false}
              iconClassName="size-3.5"
            />
          ))}
        </span>
        <span className="truncate">{label}</span>
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div className="space-y-0.5 text-xs">
          <p>Loaded by {loadedNames}.</p>
          <p className="text-muted-foreground">Not loaded by {missingNames}.</p>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

const SkillListItem = memo(function SkillListItem({
  item,
  canWrite,
  enabledProviders,
  showAgentExceptions = false,
  showKindBadge = false,
  showSwitches = true,
  onToggle,
  onInspect,
}: RowHandlers & { item: SkillListRow }) {
  const { row, disabled, overridden } = item;
  const lockedOff = row.disabledByProvider;
  const supportsSwitch = skillSupportsDisabling(row);
  const providerNames = row.providers.map((provider) => provider.displayName).join(", ");
  const switchControl = showSwitches ? (
    <Switch
      aria-label={`${row.name} skill`}
      checked={supportsSwitch ? !disabled && !lockedOff : !lockedOff}
      disabled={!canWrite || lockedOff || !supportsSwitch}
      onCheckedChange={(enabled) => onToggle([row], enabled)}
    />
  ) : null;

  const canOpen = onInspect !== undefined && row.paths.length > 0;
  const kindLabel =
    showKindBadge && (row.group === "plugin" || row.group === "system")
      ? row.group === "plugin"
        ? "Plugin"
        : "Built-in"
      : null;

  const rowCells = (
    <div className="grid min-w-0 flex-1 grid-cols-1 items-center gap-1 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:gap-4">
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          className={cn(
            "truncate text-sm font-medium",
            ((showSwitches && supportsSwitch && disabled) || lockedOff) && "text-muted-foreground",
          )}
        >
          {row.name}
        </span>
        {overridden ? (
          <Badge variant="info" size="sm">
            This project
          </Badge>
        ) : null}
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {lockedOff
            ? "Turned off in the agent's own settings."
            : row.description || "No description yet."}
        </span>
        {kindLabel !== null ? (
          <Badge variant="outline" size="sm" className="shrink-0">
            {kindLabel}
          </Badge>
        ) : null}
        {showAgentExceptions ? (
          <SkillAgentsExceptionChip providers={row.providers} enabledProviders={enabledProviders} />
        ) : null}
      </span>
    </div>
  );

  return (
    <li
      className={cn(
        "relative flex min-w-0 items-center justify-between gap-3 px-3 py-2.5 sm:px-4",
        canOpen && "transition-colors hover:bg-accent/50",
      )}
    >
      {canOpen ? (
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => onInspect(row)}
        >
          {rowCells}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center">{rowCells}</div>
      )}
      {showSwitches || canOpen ? (
        <span
          className={cn(
            "flex shrink-0 items-center justify-end gap-2",
            showSwitches ? "sm:w-16" : "sm:w-5",
          )}
        >
          {switchControl !== null ? (
            <span className="relative z-10 inline-flex items-center">
              {!supportsSwitch && !lockedOff ? (
                <Tooltip>
                  <TooltipTrigger render={<span className="inline-flex" />}>
                    {switchControl}
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    {providerNames} doesn&apos;t support turning skills off here.
                  </TooltipPopup>
                </Tooltip>
              ) : (
                switchControl
              )}
            </span>
          ) : null}
          {canOpen ? (
            <ChevronRightIcon
              aria-hidden
              className="pointer-events-none size-4 shrink-0 text-muted-foreground"
            />
          ) : null}
        </span>
      ) : null}
    </li>
  );
});

/** One section: its name and count, then its skills. */
export function SkillListSection({
  icon,
  title,
  hint,
  total,
  items,
  emptyText,
  showSwitches = true,
  ...handlers
}: RowHandlers & {
  icon?: ReactNode;
  title: string;
  /** A short muted phrase beside the name, in plain words. */
  hint: string;
  /** Every skill in the section before the search narrows it. */
  total: number;
  items: ReadonlyArray<SkillListRow>;
  emptyText: string;
}) {
  const hasAnyInspectable =
    handlers.onInspect !== undefined && items.some((item) => item.row.paths.length > 0);
  return (
    <section className="space-y-2.5">
      <h2 className="flex min-h-7 items-center gap-2 px-3 text-sm font-normal text-foreground/70 sm:px-4">
        <span className="inline-flex shrink-0 items-center gap-1.5">
          {icon}
          <span>
            {title} · {total}
          </span>
        </span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span>
      </h2>
      <SettingsGroup>
        {items.length === 0 ? (
          <p className="px-3 py-5 text-sm text-muted-foreground sm:px-4">{emptyText}</p>
        ) : (
          <>
            <div className="hidden items-center justify-between gap-3 border-b border-border/50 px-3 py-2 text-xs text-muted-foreground sm:flex sm:px-4">
              <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,12rem)_minmax(0,1fr)] items-center gap-4">
                <span>Skill</span>
                <span>Description</span>
              </div>
              {showSwitches || hasAnyInspectable ? (
                <span aria-hidden className={cn("shrink-0", showSwitches ? "w-16" : "w-5")} />
              ) : null}
            </div>
            <ul className="divide-y divide-border/50">
              {items.map((item) => (
                <SkillListItem
                  key={item.row.name}
                  item={item}
                  showSwitches={showSwitches}
                  {...handlers}
                />
              ))}
            </ul>
          </>
        )}
      </SettingsGroup>
    </section>
  );
}
