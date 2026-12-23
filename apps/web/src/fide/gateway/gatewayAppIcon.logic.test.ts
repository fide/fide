import { describe, expect, it } from "vite-plus/test";

import {
  catalogIconsByPackage,
  isBuiltInFideApp,
  isLoadableIconSrc,
  resolveAppIcon,
  resolveCatalogEntryIcon,
} from "./gatewayAppIcon.logic";
import type { GatewayApp, GatewayCatalogEntry } from "./gatewaySchemas";

type IconApp = Pick<GatewayApp, "slug" | "copiedFrom" | "requirements">;

const app = (overrides: Partial<IconApp>): IconApp => ({
  slug: "app",
  copiedFrom: null,
  requirements: { accounts: {} },
  ...overrides,
});

const catalogEntry = (pkg: string, icons: GatewayCatalogEntry["icons"]): GatewayCatalogEntry => ({
  id: pkg,
  package: pkg,
  name: pkg,
  description: "",
  auth: [],
  icons,
});

describe("resolveAppIcon", () => {
  const catalog = catalogIconsByPackage([
    catalogEntry("@catalog/cal-com", [
      { src: "https://icons.example/cal-light.svg", theme: "light" },
      { src: "https://icons.example/cal-dark.svg", theme: "dark" },
    ]),
  ]);

  it("gives the built-in app the Fide mark by its origin, whatever its name or slug", () => {
    const builtIn = app({
      slug: "renamed-tools",
      copiedFrom: {
        reference: "https://gateway.fide.work/openapi.json",
        name: "executor",
        commit: null,
      },
    });
    expect(isBuiltInFideApp(builtIn)).toBe(true);
    expect(resolveAppIcon(builtIn, catalog)).toEqual({ kind: "fide" });
    expect(resolveAppIcon(app({ slug: "executor" }), catalog)).toEqual({ kind: "generic" });
    const lookalike = app({
      slug: "executor",
      copiedFrom: { reference: "r", name: "@catalog/executor", commit: null },
    });
    expect(isBuiltInFideApp(lookalike)).toBe(false);
    expect(resolveAppIcon(lookalike, catalog)).toEqual({ kind: "generic" });
  });

  it("prefers declared icons, then the catalog entry the app came from", () => {
    const declared = app({
      requirements: {
        accounts: {},
        icons: [{ src: "data:image/png;base64,AAAA" }],
      },
      copiedFrom: { reference: "r", name: "@catalog/cal-com", commit: null },
    });
    expect(resolveAppIcon(declared, catalog)).toEqual({
      kind: "image",
      light: "data:image/png;base64,AAAA",
      dark: "data:image/png;base64,AAAA",
    });
    const fromCatalog = app({
      copiedFrom: { reference: "r", name: "@catalog/cal-com", commit: null },
    });
    expect(resolveAppIcon(fromCatalog, catalog)).toEqual({
      kind: "image",
      light: "https://icons.example/cal-light.svg",
      dark: "https://icons.example/cal-dark.svg",
    });
  });

  it("drops unsafe icon URLs and falls back to a generic icon", () => {
    const unsafe = app({
      requirements: {
        accounts: {},
        icons: [{ src: "javascript:alert(1)" }, { src: "http://icons.example/x.png" }],
      },
    });
    expect(resolveAppIcon(unsafe, catalog)).toEqual({ kind: "generic" });
    expect(
      resolveCatalogEntryIcon(catalogEntry("@catalog/x", [{ src: "data:text/html,<b>" }])),
    ).toEqual({
      kind: "generic",
    });
  });
});

describe("isLoadableIconSrc", () => {
  it("accepts https and image data URLs only", () => {
    expect(isLoadableIconSrc("https://icons.example/a.png")).toBe(true);
    expect(isLoadableIconSrc("data:image/svg+xml;utf8,<svg/>")).toBe(true);
    expect(isLoadableIconSrc("data:text/html;base64,AAAA")).toBe(false);
    expect(isLoadableIconSrc("/favicon.png")).toBe(false);
  });
});
