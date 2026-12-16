import type { GatewayApp, GatewayAppIcon, GatewayCatalogEntry } from "./gatewaySchemas";

export type AppIconSource =
  | { readonly kind: "fide" }
  | { readonly kind: "image"; readonly light: string; readonly dark: string }
  | { readonly kind: "generic" };

const GENERIC: AppIconSource = { kind: "generic" };

/** Icons come from app authors; only `https:` and raster or SVG `data:` images reach an `<img>`. */
export function isLoadableIconSrc(src: string): boolean {
  if (/^data:image\/(?:svg\+xml|png|webp|jpeg)[;,]/u.test(src)) return true;
  if (!URL.canParse(src)) return false;
  return new URL(src).protocol === "https:";
}

function themedSource(icons: readonly GatewayAppIcon[]): AppIconSource | null {
  const usable = icons.filter((icon) => isLoadableIconSrc(icon.src));
  const pick = (theme: "light" | "dark") =>
    (
      usable.find((icon) => icon.theme === theme) ??
      usable.find((icon) => icon.theme === undefined) ??
      usable[0]
    )?.src;
  const light = pick("light");
  const dark = pick("dark");
  return light === undefined || dark === undefined ? null : { kind: "image", light, dark };
}

/**
 * The gateway's own app. Only the gateway copies apps from its built-in `executor` catalog
 * package (`executorCopyOrigin`), so the origin identifies it; registry packages are scoped.
 * Name and slug both change on rename, and a third-party app named "Executor" never matches.
 */
export function isBuiltInFideApp(app: Pick<GatewayApp, "copiedFrom">): boolean {
  return app.copiedFrom?.name === "executor";
}

export function catalogIconsByPackage(
  catalog: readonly GatewayCatalogEntry[],
): ReadonlyMap<string, readonly GatewayAppIcon[]> {
  return new Map(
    catalog.filter((entry) => entry.icons.length > 0).map((entry) => [entry.package, entry.icons]),
  );
}

/** Declared icons first, then the catalog entry the app was installed from. */
export function resolveAppIcon(
  app: Pick<GatewayApp, "copiedFrom" | "requirements">,
  catalogIcons: ReadonlyMap<string, readonly GatewayAppIcon[]>,
): AppIconSource {
  if (isBuiltInFideApp(app)) return { kind: "fide" };
  const declared = themedSource(app.requirements.icons ?? []);
  if (declared !== null) return declared;
  const origin = app.copiedFrom?.name;
  const fromCatalog = origin === undefined ? undefined : catalogIcons.get(origin);
  return (fromCatalog === undefined ? null : themedSource(fromCatalog)) ?? GENERIC;
}

export function resolveCatalogEntryIcon(entry: GatewayCatalogEntry): AppIconSource {
  return themedSource(entry.icons) ?? GENERIC;
}
