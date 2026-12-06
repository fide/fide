import { type ComponentType, lazy, type ReactNode, Suspense } from "react"

export const WORKSPACE_ICON_COLORS = [
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const

export type WorkspaceIconColor = (typeof WORKSPACE_ICON_COLORS)[number]

/** A workspace icon as the Fide backend returns it, with an uploaded image resolved to its URL. */
export type WorkspaceIcon =
  | { readonly kind: "lucide"; readonly name: string; readonly color: WorkspaceIconColor }
  | { readonly kind: "emoji"; readonly emoji: string }
  | { readonly kind: "monogram"; readonly text: string; readonly color: WorkspaceIconColor }
  | { readonly kind: "image"; readonly url: string }

// Literal class names, so each app's Tailwind build finds them in this package.
const COLOR_CLASS: Record<WorkspaceIconColor, string> = {
  gray: "text-gray-600 dark:text-gray-400",
  red: "text-red-600 dark:text-red-400",
  orange: "text-orange-600 dark:text-orange-400",
  amber: "text-amber-600 dark:text-amber-400",
  yellow: "text-yellow-600 dark:text-yellow-400",
  lime: "text-lime-600 dark:text-lime-400",
  green: "text-green-600 dark:text-green-400",
  emerald: "text-emerald-600 dark:text-emerald-400",
  teal: "text-teal-600 dark:text-teal-400",
  cyan: "text-cyan-600 dark:text-cyan-400",
  sky: "text-sky-600 dark:text-sky-400",
  blue: "text-blue-600 dark:text-blue-400",
  indigo: "text-indigo-600 dark:text-indigo-400",
  violet: "text-violet-600 dark:text-violet-400",
  purple: "text-purple-600 dark:text-purple-400",
  fuchsia: "text-fuchsia-600 dark:text-fuchsia-400",
  pink: "text-pink-600 dark:text-pink-400",
  rose: "text-rose-600 dark:text-rose-400",
}

const TINT = { backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }

function toPascalName(name: string): string {
  return name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")
}

// The whole icon set loads as one chunk, and only once a workspace uses a Lucide icon. Each app
// resolves `lucide-react` to its own copy, the one its icon picker lists names from.
const LucideIcon = lazy(() =>
  import("lucide-react").then((lucide) => {
    const icons = new Set<unknown>(Object.values(lucide.icons))
    const exports: Record<string, unknown> = lucide
    return {
      default: function LucideIcon({ name }: { readonly name: string }) {
        const icon = exports[toPascalName(name)]
        const Icon = (icons.has(icon) ? icon : lucide.Building2) as ComponentType<{
          className?: string
        }>
        return <Icon className="size-[60%]" />
      },
    }
  }),
)

function stringToHue(text: string): number {
  let hash = 0
  for (const char of text) hash = char.charCodeAt(0) + ((hash << 5) - hash)
  return Math.abs(hash) % 360
}

/** Circular workspace avatar: its icon when set, or a gradient derived from `seed`. */
export function WorkspaceAvatar({
  seed,
  icon,
  className = "size-4",
}: {
  readonly seed: string
  readonly icon: WorkspaceIcon | null | undefined
  readonly className?: string
}): ReactNode {
  const shape = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ring-1 ring-border/50 ${className}`
  if (icon?.kind === "image") {
    return <img src={icon.url} alt="" aria-hidden className={`${shape} object-cover`} />
  }
  if (icon?.kind === "lucide") {
    return (
      <span aria-hidden className={`${shape} ${COLOR_CLASS[icon.color]}`} style={TINT}>
        <Suspense fallback={null}>
          <LucideIcon name={icon.name} />
        </Suspense>
      </span>
    )
  }
  if (icon?.kind === "emoji" || icon?.kind === "monogram") {
    const monogram = icon.kind === "monogram"
    return (
      <span
        aria-hidden
        className={`${shape} ${monogram ? COLOR_CLASS[icon.color] : "bg-muted"}`}
        style={monogram ? TINT : undefined}
      >
        {/* SVG text scales with the avatar, which is sized only by `className`. */}
        <svg viewBox="0 0 16 16" className="size-full select-none">
          <text
            x="8"
            y={monogram ? "10.8" : "11.6"}
            textAnchor="middle"
            fill="currentColor"
            fontSize={monogram ? "7.5" : "9"}
            fontWeight={monogram ? "700" : undefined}
            className={monogram ? "font-mono" : undefined}
          >
            {monogram ? icon.text : icon.emoji}
          </text>
        </svg>
      </span>
    )
  }
  const hue = stringToHue(seed)
  return (
    <span
      aria-hidden
      className={shape}
      style={{
        backgroundImage: `linear-gradient(135deg, oklch(0.35 0.08 ${hue}), oklch(0.25 0.05 ${hue + 40}))`,
      }}
    />
  )
}
