import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vite-plus/test"

import { Button, InlineButton } from "#ui/index.ts"

describe("Button", () => {
  it("defaults to type=button", () => {
    expect(renderToStaticMarkup(<Button>Go</Button>)).toContain('type="button"')
  })

  it("leaves type to a custom rendered element", () => {
    const html = renderToStaticMarkup(<Button render={<a href="/x" />}>Go</Button>)
    expect(html).toMatch(/^<a /)
    expect(html).not.toContain("type=")
  })

  it("merges a caller class over the variant class", () => {
    const html = renderToStaticMarkup(<Button size="sm" className="h-12">Go</Button>)
    const classes = /class="([^"]*)"/.exec(html)?.[1]?.split(" ")
    expect(classes).toContain("h-12")
    expect(classes).not.toContain("h-7")
  })

  it("InlineButton applies tone and default type", () => {
    const html = renderToStaticMarkup(<InlineButton tone="muted">More</InlineButton>)
    expect(html).toContain('type="button"')
    expect(html).toContain("text-muted-foreground")
  })
})
