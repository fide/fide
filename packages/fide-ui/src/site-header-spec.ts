export {
  FIDE_MARK_DOT,
  FIDE_MARK_RECTS,
  FIDE_MARK_VIEW_BOX,
  FIDE_WORDMARK_ICON_SIZE,
} from "#ui/fide-mark.ts"

export type SitePage = "home" | "pricing" | "t3-code" | "docs" | "legal"

export interface SiteHeaderSection {
  readonly label: string
  readonly href: string
}

export interface SiteNavLink {
  readonly href: string
  readonly label: string
  readonly active?: boolean
}

export const SITE_HEADER_CTA_LIGHT =
  "inline-flex h-9 items-center rounded-full border-0 bg-[#111111] px-4 text-[13.5px] font-medium text-white shadow-none transition-colors hover:bg-[#2b2b2b]"

export const SITE_HEADER_CTA_THEMED =
  "inline-flex h-9 items-center rounded-full bg-foreground px-4 text-[13.5px] font-medium text-background transition-opacity hover:opacity-85"

/**
 * Single authoritative set of header layout and surface classes shared between
 * `apps/marketing` (React `SiteHeader`) and `apps/docs` (Astro `DocsHeader`).
 */
export function getSiteHeaderClasses({
  surface = "light",
  contained = true,
}: {
  readonly surface?: "light" | "themed" | undefined
  readonly contained?: boolean | undefined
} = {}) {
  const themed = surface === "themed"
  return {
    header: [
      "sticky top-0 z-40 border-b backdrop-blur-md",
      themed
        ? "border-border/70 bg-background/95 text-foreground"
        : "border-black/[0.06] bg-white/95 text-[#111111]",
    ].join(" "),
    inner: [
      "relative flex h-16 items-center justify-between gap-4",
      contained ? "mx-auto max-w-[1250px] px-5 sm:px-8" : "px-4 md:px-6",
    ].join(" "),
    left: "flex min-w-0 items-center gap-6 sm:gap-7",
    brandGroup: "flex min-w-0 items-center gap-3",
    logoLink: [
      "inline-flex shrink-0 items-center gap-[0.5em] rounded-lg py-1 text-[19px] leading-none tracking-tight transition-opacity hover:opacity-75",
      themed ? "text-foreground" : "text-[#111111]",
    ].join(" "),
    sectionLink: [
      "inline-flex shrink-0 items-center border-l pl-3 text-[15px] font-medium leading-5 transition-colors",
      themed
        ? "border-border text-muted-foreground hover:text-foreground"
        : "border-black/[0.12] text-[#666666] hover:text-[#111111]",
    ].join(" "),
    nav: [
      "hidden items-center gap-4 text-[14.5px] leading-5 md:flex",
      themed ? "text-muted-foreground" : "text-[#525252]",
    ].join(" "),
    navLink: themed
      ? "transition-colors hover:text-foreground"
      : "transition-colors hover:text-[#111111]",
    // Color only: a heavier weight widens the active link and shifts the rest of the nav.
    navLinkActive: themed ? "text-foreground" : "text-[#111111]",
    right: "flex shrink-0 items-center gap-1.5 sm:gap-2",
  } as const
}

/**
 * Canonical top-level site navigation shared between `fide.work` marketing pages and `/docs`.
 * Mirrors Rakazo's header pattern: when `section` is set (e.g. `{ label: "Docs", href: "/docs" }`),
 * that section's badge sits beside the logo and its duplicate nav link is omitted.
 */
export function getSiteNavLinks({
  page,
  section,
}: {
  readonly page?: SitePage | undefined
  readonly section?: SiteHeaderSection | undefined
} = {}): readonly SiteNavLink[] {
  const sectionHref = (id: string) => (page === "home" ? `#${id}` : `/home#${id}`)
  const links: SiteNavLink[] = [
    { href: sectionHref("control"), label: "Control" },
    { href: sectionHref("environments"), label: "Environments" },
    { href: "/docs", label: "Docs", active: page === "docs" },
    { href: "/pricing", label: "Pricing", active: page === "pricing" },
  ]
  if (!section) return links
  const normalizedSection = section.href.replace(/\/+$/, "") || "/"
  return links.filter((link) => (link.href.replace(/\/+$/, "") || "/") !== normalizedSection)
}

/**
 * Light/dark choice shared by every page on fide.work: marketing and `/docs`. Blume (which builds
 * `/docs`) hardcodes this key and its `"light" | "dark"` values, so marketing reuses it rather than
 * defining its own; no stored value means follow the system. Both set `data-theme` on `<html>`.
 */
export const SITE_THEME_STORAGE_KEY = "blume-theme"

/**
 * Inline in `<head>` before any stylesheet paints so the first frame already has the right theme.
 * Follows system changes until the visitor picks a theme with the toggle.
 */
export const SITE_THEME_INIT_SCRIPT = `(()=>{const k=${JSON.stringify(SITE_THEME_STORAGE_KEY)};const r=document.documentElement;const q=matchMedia("(prefers-color-scheme: dark)");const stored=()=>{try{const v=localStorage.getItem(k);return v==="light"||v==="dark"?v:null;}catch{return null;}};const apply=()=>{r.dataset.theme=stored()??(q.matches?"dark":"light");};apply();q.addEventListener("change",apply);addEventListener("storage",(e)=>{if(e.key===k)apply();});document.addEventListener("click",(e)=>{const t=e.target instanceof Element?e.target.closest("[data-site-theme-toggle]"):null;if(!t)return;const next=r.dataset.theme==="dark"?"light":"dark";r.dataset.theme=next;try{localStorage.setItem(k,next);}catch{}});})();`
