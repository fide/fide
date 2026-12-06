import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vite-plus/test"

import { FideLogo, FideProductLogo } from "#ui/index.ts"

describe("brand", () => {
  it("writes Fide in bold with the icon by default and can omit the icon", () => {
    const withIcon = renderToStaticMarkup(<FideLogo />)
    expect(withIcon).toContain('data-slot="fide-icon"')
    expect(withIcon).toContain('width="1.125em" height="1.125em"')
    expect(withIcon).toContain('<span class="font-bold">Fide</span>')

    const wordmarkOnly = renderToStaticMarkup(<FideLogo showIcon={false} />)
    expect(wordmarkOnly).not.toContain('data-slot="fide-icon"')
    expect(wordmarkOnly).toContain('<span class="font-bold">Fide</span>')
  })

  it("writes Fide <Product> with a space, only Fide bold, and an optional icon", () => {
    for (const [product, label] of [
      ["brain", "Brain"],
      ["code", "Code"],
      ["gateway", "Gateway"],
    ] as const) {
      const html = renderToStaticMarkup(<FideProductLogo product={product} />)
      expect(html).toContain('data-slot="fide-icon"')
      expect(html).toContain(
        `<span class="font-bold">Fide</span> <span class="font-normal">${label}</span>`,
      )
    }

    const wordmarkOnly = renderToStaticMarkup(<FideProductLogo product="code" showIcon={false} />)
    expect(wordmarkOnly).not.toContain('data-slot="fide-icon"')
    expect(wordmarkOnly).toContain(
      '<span class="font-bold">Fide</span> <span class="font-normal">Code</span>',
    )
  })
})
