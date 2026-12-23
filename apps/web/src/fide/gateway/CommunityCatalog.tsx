import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import * as Effect from "effect/Effect";
import { useState } from "react";
import { ExternalLinkIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { toastManager } from "~/components/ui/toast";
import { ensureLocalApi } from "~/localApi";
import { AppRead } from "./app/AppRead";
import { CatalogCard, CatalogGrid } from "./CatalogGrid";
import { CatalogReview, SourcePreview } from "./CatalogReview";
import {
  communityIcon,
  communityListings,
  communitySource,
  originalListing,
  type Listing,
} from "./executorCatalog";
import { GatewayAppIcon } from "./GatewayAppIcon";
import { isLoadableIconSrc } from "./gatewayAppIcon.logic";
import type { GatewayApp } from "./gatewaySchemas";

export function AppOrigin({ origin }: { origin: NonNullable<GatewayApp["copiedFrom"]> }) {
  const href = originalListing(origin);
  return (
    <div className="flex flex-wrap items-center gap-2 break-all text-xs text-muted-foreground">
      <span>
        {href ? "Executor Community · " : "From "}
        {origin.name}
      </span>
      {origin.commit && <code>{origin.commit.slice(0, 8)}</code>}
      {href && (
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            try {
              await ensureLocalApi().shell.openExternal(href);
            } catch {
              toastManager.add({ type: "error", title: "Could not open the original listing." });
            }
          }}
        >
          View original <ExternalLinkIcon className="size-3" />
        </Button>
      )}
    </div>
  );
}
function Icon({ entry }: { entry: Listing }) {
  const [icon] = useState(() =>
    Atom.make(Effect.promise((signal) => communityIcon(entry, signal))),
  );
  const result = useAtomValue(icon);
  const image = result._tag === "Success" && result.value.ok ? result.value.data.src : undefined;
  const src = image?.startsWith("data:") && isLoadableIconSrc(image) ? image : undefined;
  return (
    <GatewayAppIcon source={src ? { kind: "image", light: src, dark: src } : { kind: "generic" }} />
  );
}
export function communityTitle(entry: Listing) {
  return entry.title?.trim() || entry.name.split("/")[1] || entry.name;
}
export function CommunityReview({
  entry,
  installing,
  error,
  install,
}: {
  entry: Listing;
  installing: boolean;
  error: string | null;
  install: (name: string) => void;
}) {
  const [name, setName] = useState(communityTitle(entry));
  const [trusted, setTrusted] = useState(false);
  const publisher = entry.name.split("/")[0];
  return (
    <AppRead load={(signal) => communitySource(entry, signal)}>
      {({ files }) => (
        <CatalogReview preview={<SourcePreview files={files} />}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!installing && trusted && name.trim()) install(name.trim());
            }}
          >
            <div className="flex items-start gap-3">
              <Icon entry={entry} />
              <div className="min-w-0 wrap-anywhere">
                <h3 className="font-medium">{communityTitle(entry)}</h3>
                <p className="text-xs text-muted-foreground">{entry.name}</p>
              </div>
            </div>
            {entry.description && (
              <p className="text-muted-foreground wrap-anywhere">{entry.description}</p>
            )}
            <div className="text-xs text-muted-foreground">
              {entry.publishedAt && (
                <p>Published {new Date(entry.publishedAt).toLocaleDateString()}</p>
              )}
              Revision <code className="break-all">{entry.commit}</code>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="community-app-name">App name</Label>
              <Input
                id="community-app-name"
                value={name}
                disabled={installing}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              This deploys an independent copy of third-party code in your Fide workspace. It can
              use accounts you connect. Updates from the publisher won’t apply automatically.
            </p>
            <label className="flex items-start gap-2">
              <Checkbox
                checked={trusted}
                disabled={installing}
                onCheckedChange={(v) => setTrusted(v === true)}
              />
              <span className="wrap-anywhere">I trust this code from {publisher}.</span>
            </label>
            {error && (
              <p role="alert" className="text-destructive wrap-anywhere">
                {error}
              </p>
            )}
            <Button type="submit" size="sm" disabled={installing || !trusted || !name.trim()}>
              {installing ? "Installing…" : "Install and deploy"}
            </Button>
          </form>
        </CatalogReview>
      )}
    </AppRead>
  );
}

export function CommunityCatalog({
  query,
  onSelect,
}: {
  query: string;
  onSelect: (entry: Listing) => void;
}) {
  const needle = query.trim().toLowerCase();
  return (
    <AppRead load={communityListings}>
      {(entries) => (
        <CatalogGrid
          key={needle}
          items={entries.filter((item) =>
            [item.name, item.title, item.description].some((value) =>
              value?.toLowerCase().includes(needle),
            ),
          )}
          empty={needle ? `No community apps match “${query.trim()}”.` : "No community apps yet."}
        >
          {(item) => (
            <CatalogCard
              key={item.name + item.commit}
              icon={<Icon entry={item} />}
              name={communityTitle(item)}
              detail={item.name.split("/")[0]}
              description={item.description}
              onSelect={() => onSelect(item)}
            />
          )}
        </CatalogGrid>
      )}
    </AppRead>
  );
}
