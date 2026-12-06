# @fide-work/ui

Shared UI primitives for Fide apps: `Button`, `buttonVariants`, `InlineButton`, `Dialog` and its parts, `Input`, `Label`, the brand marks `FideIcon`, `FideLogo`, and `FideProductLogo`, and host icons `E2BIcon` and `FlyIoIcon`. They are shadcn `base-nova` components on `@base-ui/react`, styled with Tailwind classes and the shadcn theme tokens (`bg-background`, `text-foreground`, `border-input`, `bg-primary`, `ring`, ...).

The package is a workspace package exporting TypeScript source directly from `src/`.

## Using it in an app

The host provides `react`, `react-dom` and `@base-ui/react`, defines the theme tokens, and must let Tailwind scan the built package, or the classes are missing from its CSS:

```css
@source "../../../packages/fide-ui/src";
```

The path is relative to the CSS file.

`Dialog` also uses the host's `dialog-glass` and `dialog-backdrop` utilities, so a dialog takes the host's glass surface and theme background like its own dialogs do. Define both with `@utility`; without them a dialog has no background.

The components need no icon library or animation plugin. The dialog's close icon is an inline SVG, and it animates with Base UI `data-starting-style` and `data-ending-style` classes.

## Components

- `Button` renders a `<button>` with `type="button"`. Pass `render` to draw another element, such as a router link; `type` is then left alone. Variants: `default`, `outline`, `secondary`, `ghost`, `ghost-muted`, `destructive`, `destructive-outline`, `link`.
- `FideIcon` is the Fide mark in `currentColor`, sized `1em`. `FideLogo` renders bold "Fide"; `FideProductLogo` takes `product` (`"brain" | "code" | "gateway"`) and renders bold "Fide" followed by a space and the regular product name. Both size the icon relative to the wordmark font size by default (`showIcon={false}` omits it, `iconClassName` sizes it). Set the font size on `className` to scale the logo; `wordmarkClassName` styles the text, for example to hide it when a sidebar collapses. `E2BIcon` and `FlyIoIcon` render the sandbox host marks in `currentColor`.
- `InlineButton` is a text-style button with `tone` `default` or `muted`.
- `Input` puts `className` on its wrapper (`data-slot="input-control"`). `unstyled` drops the field chrome and `nativeInput` renders a plain `<input>`.
- `DialogContent` takes `showCloseButton` and `bottomStickOnMobile`; `DialogFooter` takes `variant="bare"` to drop its bar.

`components.json` holds the shadcn settings. Add or update a component with `pnpm dlx shadcn@latest add <name>` from this directory, then reapply what differs from the stock output: no `"use client"`, an inline SVG close icon instead of `lucide-react`, and Base UI transition classes instead of `tw-animate-css`.

## License

Source code is licensed under the [MIT License](./LICENSE). The Fide name, wordmark, logos, and branding are not covered by the MIT License; see [TRADEMARK.md](./TRADEMARK.md).
