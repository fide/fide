import { useState } from "react";
import { BadgeCheckIcon, UsersIcon } from "lucide-react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Dialog } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { toastManager } from "~/components/ui/toast";
import { DialogNavItem } from "../DialogNavItem";
import { ToolDetailPopup } from "../ToolDetailDialog";
import { useToolsFilter } from "../ToolsFilters";
import { AppRead, Empty } from "./app/AppRead";
import { CatalogCard, CatalogGrid } from "./CatalogGrid";
import { CatalogReview, SourcePreview } from "./CatalogReview";
import { CommunityCatalog, CommunityReview, communityTitle } from "./CommunityCatalog";
import { hasPublicSource, officialSource, type Listing } from "./executorCatalog";
import { filterCatalogEntries, formatGatewayErrorSummary } from "./gatewayApps.logic";
import { GatewayAppIcon } from "./GatewayAppIcon";
import { resolveCatalogEntryIcon } from "./gatewayAppIcon.logic";
import { gatewayClient } from "./gatewayClient";
import { GatewayDialogHeading, GatewayDialogSidebar } from "./GatewayDialogHeading";
import type { GatewayCatalogEntry } from "./gatewaySchemas";

const sources = {
  Official: {
    icon: BadgeCheckIcon,
    description: "Hosted integrations available for your workspace.",
  },
  Community: {
    icon: UsersIcon,
    description: "Third-party apps published on Executor. Review the source before installing.",
  },
};
type Source = keyof typeof sources;
type Selection =
  | { source: "Official"; entry: GatewayCatalogEntry }
  | { source: "Community"; entry: Listing };

function OfficialInstall({
  entry,
  installing,
  error,
  install,
}: {
  entry: GatewayCatalogEntry;
  installing: boolean;
  error: string | null;
  install: (name: string) => void;
}) {
  const [name, setName] = useState(entry.name);
  return (
    <CatalogReview
      preview={
        hasPublicSource(entry) ? (
          <AppRead load={(signal) => officialSource(entry, signal)}>
            {({ files }) => <SourcePreview files={files} />}
          </AppRead>
        ) : (
          <Empty>
            Your gateway generates this app, so there is no published source to preview.
          </Empty>
        )
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!installing && name.trim()) install(name.trim());
        }}
      >
        <div className="flex items-start gap-3">
          <GatewayAppIcon source={resolveCatalogEntryIcon(entry)} />
          <div className="min-w-0 space-y-1.5">
            <h3 className="font-medium wrap-anywhere">{entry.name}</h3>
            <div className="flex flex-wrap gap-1.5">
              {entry.category && (
                <Badge variant="outline" size="sm">
                  {entry.category}
                </Badge>
              )}
              {entry.auth.map((auth) => (
                <Badge key={auth.method} variant="outline" size="sm">
                  {auth.kind === "oauth2" ? "OAuth" : auth.label || "API key"}
                </Badge>
              ))}
            </div>
          </div>
        </div>
        {entry.description && (
          <p className="text-muted-foreground wrap-anywhere">{entry.description}</p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="catalog-app-name">App name</Label>
          <Input
            id="catalog-app-name"
            required
            value={name}
            disabled={installing}
            onChange={(event) => setName(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Choose a unique name in your workspace. After installing, connect an account to see the
            exact tools it can use.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-destructive wrap-anywhere">
            {error}
          </p>
        )}
        <Button type="submit" size="sm" disabled={installing || !name.trim()}>
          {installing ? "Installing…" : "Install app"}
        </Button>
      </form>
    </CatalogReview>
  );
}

export function AppCatalogDialog({
  workspacePublicId,
  catalog,
  onClose,
  onInstalled,
}: {
  workspacePublicId: string;
  catalog: readonly GatewayCatalogEntry[];
  onClose: () => void;
  onInstalled: () => void;
}) {
  const [source, setSource] = useState<Source>("Official");
  const [search, setSearch] = useToolsFilter("catalogSearch", "");
  const [selected, setSelected] = useState<Selection>();
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const select = (next: Selection | undefined) => {
    if (installing) return;
    setError(null);
    setSelected(next);
  };
  const install = async (request: () => ReturnType<typeof gatewayClient.installCatalogApp>) => {
    setInstalling(true);
    setError(null);
    const result = await request();
    setInstalling(false);
    if (!result.ok) {
      setError(formatGatewayErrorSummary(result.error));
      return;
    }
    toastManager.add({ type: "success", title: `Installed ${result.data.name}` });
    onInstalled();
    onClose();
  };
  const query = search.trim();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !installing) onClose();
      }}
    >
      <ToolDetailPopup>
        <div className="flex min-h-0 flex-1 flex-col bg-background text-sm md:flex-row">
          <GatewayDialogSidebar name="App catalog" onClose={onClose} busy={installing}>
            <nav
              aria-label="Catalog sources"
              className="flex flex-wrap gap-1 px-3 md:flex-col md:flex-nowrap"
            >
              {(Object.keys(sources) as Source[]).map((key) => {
                const Icon = sources[key].icon;
                return (
                  <DialogNavItem
                    key={key}
                    active={source === key}
                    label={key}
                    icon={<Icon />}
                    onSelect={() => {
                      if (installing) return;
                      select(undefined);
                      setSource(key);
                    }}
                  />
                );
              })}
            </nav>
          </GatewayDialogSidebar>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <GatewayDialogHeading
              kind="App catalog"
              section={source}
              busy={installing}
              detail={
                selected && {
                  name:
                    selected.source === "Official"
                      ? selected.entry.name
                      : communityTitle(selected.entry),
                  onBack: () => select(undefined),
                }
              }
            />
            {selected && (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 md:px-8 md:pb-8">
                {selected.source === "Official" ? (
                  <OfficialInstall
                    entry={selected.entry}
                    installing={installing}
                    error={error}
                    install={(name) =>
                      void install(() =>
                        gatewayClient.installCatalogApp(workspacePublicId, {
                          entry: selected.entry.id,
                          name,
                        }),
                      )
                    }
                  />
                ) : (
                  <CommunityReview
                    entry={selected.entry}
                    installing={installing}
                    error={error}
                    install={(name) =>
                      void install(() =>
                        gatewayClient.installCommunityApp(workspacePublicId, name, selected.entry),
                      )
                    }
                  />
                )}
              </div>
            )}
            {/* Stay mounted behind an open app so going back keeps the loaded results. */}
            <div className={selected ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
              <div className="shrink-0 space-y-3 px-5 pt-5 pb-4 md:px-8">
                <p className="text-muted-foreground">{sources[source].description}</p>
                <Input
                  type="search"
                  placeholder="Search apps…"
                  aria-label={`Search ${source.toLowerCase()} apps`}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <div
                key={source}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 md:px-8 md:pb-8"
              >
                {source === "Official" ? (
                  <CatalogGrid
                    key={query}
                    items={filterCatalogEntries(catalog, search)}
                    empty={
                      catalog.length
                        ? `No official apps match “${query}”.`
                        : "No catalog apps are available from the gateway right now."
                    }
                  >
                    {(entry) => (
                      <CatalogCard
                        key={entry.id}
                        icon={<GatewayAppIcon source={resolveCatalogEntryIcon(entry)} />}
                        name={entry.name}
                        detail={entry.category}
                        description={entry.description}
                        onSelect={() => select({ source: "Official", entry })}
                      />
                    )}
                  </CatalogGrid>
                ) : (
                  <CommunityCatalog
                    query={search}
                    onSelect={(entry) => select({ source: "Community", entry })}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </ToolDetailPopup>
    </Dialog>
  );
}
