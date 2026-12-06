import { FileCode2Icon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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
  readonly onToggle: (rows: ReadonlyArray<SkillRow>, enabled: boolean) => void;
  readonly onInspect?: ((row: SkillRow) => void) | undefined;
}

function SkillProvidersChip({
  providers,
  enabledProviders,
}: {
  readonly providers: ReadonlyArray<SkillProviderRef>;
  readonly enabledProviders: ReadonlyArray<SkillProviderRef>;
}) {
  if (providers.length === 0) return null;
  const loadedIds = new Set(providers.map((provider) => provider.instanceId));
  const missing = enabledProviders.filter((provider) => !loadedIds.has(provider.instanceId));
  const loadedNames = providers.map((provider) => provider.displayName).join(", ");
  const missingNames = missing.map((provider) => provider.displayName).join(", ");
  const single = providers[0];
  const label =
    providers.length === 1 && single !== undefined
      ? missing.length > 0
        ? `${single.displayName} only`
        : single.displayName
      : missing.length === 0 && enabledProviders.length > 1
        ? "All providers"
        : loadedNames;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="hidden max-w-48 items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 text-xs text-muted-foreground sm:inline-flex" />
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
          {missing.length > 0 ? (
            <p className="text-muted-foreground">
              Not loaded by {missingNames}.
            </p>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

const SkillListItem = memo(function SkillListItem({
  item,
  canWrite,
  enabledProviders,
  onToggle,
  onInspect,
}: RowHandlers & { item: SkillListRow }) {
  const { row, disabled, overridden } = item;
  const lockedOff = row.disabledByProvider;
  const supportsSwitch = skillSupportsDisabling(row);
  const providerNames = row.providers.map((provider) => provider.displayName).join(", ");
  const switchControl = (
    <Switch
      aria-label={`${row.name} skill`}
      checked={supportsSwitch ? !disabled && !lockedOff : !lockedOff}
      disabled={!canWrite || lockedOff || !supportsSwitch}
      onCheckedChange={(enabled) => onToggle([row], enabled)}
    />
  );

  return (
    <li className="flex min-w-0 items-center gap-3 px-3 py-2 sm:px-4">
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-sm font-medium",
            ((supportsSwitch && disabled) || lockedOff) && "text-muted-foreground",
          )}
        >
          {row.name}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {lockedOff
            ? "Turned off in the provider's own settings."
            : row.description || "No description yet."}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {overridden ? (
          <Badge variant="info" size="sm">
            This project
          </Badge>
        ) : null}
        <SkillProvidersChip providers={row.providers} enabledProviders={enabledProviders} />
        {onInspect && row.paths.length > 0 ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Inspect ${row.name} skill files`}
                  onClick={() => onInspect(row)}
                />
              }
            >
              <FileCode2Icon />
            </TooltipTrigger>
            <TooltipPopup side="top">Inspect skill files</TooltipPopup>
          </Tooltip>
        ) : null}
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
    </li>
  );
});

/** One section: its name and count, then its skills. */
export function SkillListSection({
  title,
  hint,
  total,
  items,
  emptyText,
  ...handlers
}: RowHandlers & {
  title: string;
  /** A short muted phrase beside the name, in plain words. */
  hint: string;
  /** Every skill in the section before the search narrows it. */
  total: number;
  items: ReadonlyArray<SkillListRow>;
  emptyText: string;
}) {
  return (
    <section className="space-y-2.5">
      <h2 className="flex min-h-7 items-baseline gap-2 px-3 text-sm font-normal text-foreground/70 sm:px-4">
        <span className="shrink-0">
          {title} · {total}
        </span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span>
      </h2>
      <SettingsGroup>
        {items.length === 0 ? (
          <p className="px-3 py-5 text-sm text-muted-foreground sm:px-4">{emptyText}</p>
        ) : (
          <ul className="divide-y divide-border/50">
            {items.map((item) => (
              <SkillListItem key={item.row.name} item={item} {...handlers} />
            ))}
          </ul>
        )}
      </SettingsGroup>
    </section>
  );
}
