import type * as React from "react"
import { cn } from "cn"
import {
  FIDE_MARK_DOT,
  FIDE_MARK_RECTS,
  FIDE_MARK_VIEW_BOX,
  FIDE_WORDMARK_ICON_SIZE,
} from "#ui/fide-mark.ts"

function FideIcon({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <svg
      data-slot="fide-icon"
      viewBox={FIDE_MARK_VIEW_BOX}
      width="1em"
      height="1em"
      fill="currentColor"
      aria-hidden="true"
      className={cn("shrink-0", className)}
      {...props}
    >
      {FIDE_MARK_RECTS.map((rect) => <rect key={rect.x} {...rect} />)}
      <circle {...FIDE_MARK_DOT} />
    </svg>
  )
}

const FIDE_PRODUCTS = {
  brain: "Brain",
  code: "Code",
  gateway: "Gateway",
} as const

type FideProduct = keyof typeof FIDE_PRODUCTS

type FideLogoProps = React.ComponentProps<"span"> & {
  /** Show the Fide icon mark beside the wordmark. Defaults to `true`. */
  showIcon?: boolean
  iconClassName?: string
  wordmarkClassName?: string
}

type FideProductLogoProps = FideLogoProps & {
  product: FideProduct
}

function Lockup({
  className,
  iconClassName,
  wordmarkClassName,
  showIcon = true,
  children,
  ...props
}: FideLogoProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center leading-none tracking-tight",
        showIcon && "gap-[0.5em]",
        className,
      )}
      {...props}
    >
      {showIcon ? (
        <FideIcon
          width={FIDE_WORDMARK_ICON_SIZE}
          height={FIDE_WORDMARK_ICON_SIZE}
          className={iconClassName}
        />
      ) : null}
      <span className={wordmarkClassName}>{children}</span>
    </span>
  )
}

/** The Fide mark with "Fide" in bold. Set `showIcon={false}` for the wordmark alone. */
function FideLogo(props: FideLogoProps) {
  return (
    <Lockup data-slot="fide-logo" {...props}>
      <span className="font-bold">Fide</span>
    </Lockup>
  )
}

/** The Fide mark with "Fide <Product>", "Fide" bold and the product name regular. */
function FideProductLogo({ product, ...props }: FideProductLogoProps) {
  return (
    <Lockup data-slot="fide-product-logo" data-product={product} {...props}>
      <span className="font-bold">Fide</span>{" "}
      <span className="font-normal">{FIDE_PRODUCTS[product]}</span>
    </Lockup>
  )
}

export {
  FIDE_PRODUCTS,
  FideIcon,
  FideLogo,
  FideProductLogo,
  type FideLogoProps,
  type FideProduct,
  type FideProductLogoProps,
}
