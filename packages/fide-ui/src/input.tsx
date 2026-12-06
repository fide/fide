import { Input as InputPrimitive } from "@base-ui/react/input"
import type * as React from "react"
import { cn } from "cn"

type InputProps = Omit<
  InputPrimitive.Props & React.RefAttributes<HTMLInputElement>,
  "size"
> & {
  size?: "sm" | "default" | "lg" | number
  font?: "default" | "mono"
  /** Drops the field chrome so a host (a search row, an input group) can draw its own. */
  unstyled?: boolean
  /** Renders a plain `<input>` for Base UI parts that bring their own input behavior. */
  nativeInput?: boolean
}

// `className` goes to the wrapper (`data-slot="input-control"`), which draws the border
// and focus ring from the inner input's state; the input fills it.
function Input({
  className,
  size = "default",
  font = "default",
  unstyled = false,
  nativeInput = false,
  ...props
}: InputProps) {
  const inputClassName = cn(
    "h-8 w-full min-w-0 rounded-[inherit] bg-transparent px-2.5 py-1 outline-none placeholder:text-muted-foreground",
    size === "sm" && "h-7 px-2 text-[0.8rem]",
    size === "lg" && "h-9",
    props.type === "search" &&
      "[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none",
    props.type === "number" &&
      "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
    props.type === "file" &&
      "file:me-3 file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground"
  )
  const numericSize = typeof size === "number" ? size : undefined

  let inputElement: React.ReactElement
  if (nativeInput) {
    // Base UI's `onValueChange` and function-valued `style` are not native input props.
    const { style, onValueChange: _onValueChange, ...nativeProps } = props
    inputElement = (
      <input
        className={inputClassName}
        data-slot="input"
        size={numericSize}
        style={typeof style === "function" ? undefined : style}
        {...(nativeProps as React.ComponentProps<"input">)}
      />
    )
  } else {
    inputElement = (
      <InputPrimitive
        className={inputClassName}
        data-slot="input"
        size={numericSize}
        {...props}
      />
    )
  }

  return (
    <span
      className={
        cn(
          !unstyled &&
            "relative inline-flex w-full min-w-0 rounded-lg border border-input bg-transparent text-base transition-colors has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-disabled:bg-input/50 has-disabled:opacity-50 has-aria-invalid:border-destructive has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:has-disabled:bg-input/80 dark:has-aria-invalid:border-destructive/50 dark:has-aria-invalid:ring-destructive/40",
          font === "mono" && "font-mono tabular-nums",
          className
        ) || undefined
      }
      data-size={size}
      data-slot="input-control"
    >
      {inputElement}
    </span>
  )
}

export { Input, type InputProps }
