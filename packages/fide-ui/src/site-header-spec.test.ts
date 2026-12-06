import * as NodeVM from "node:vm"
import { describe, expect, it } from "vite-plus/test"
import { SITE_THEME_INIT_SCRIPT, SITE_THEME_STORAGE_KEY } from "#ui/site-header-spec.ts"

function runInitScript({ stored, systemDark }: { stored: string | null; systemDark: boolean }) {
  const storage = new Map<string, string>(stored === null ? [] : [[SITE_THEME_STORAGE_KEY, stored]])
  const root = { dataset: {} as Record<string, string> }
  let clickHandler: ((event: { target: unknown }) => void) | undefined
  class FakeElement {
    closest(selector: string) {
      return selector === "[data-site-theme-toggle]" ? this : null
    }
  }
  NodeVM.runInNewContext(SITE_THEME_INIT_SCRIPT, {
    document: {
      documentElement: root,
      addEventListener: (_type: string, handler: typeof clickHandler) => {
        clickHandler = handler
      },
    },
    matchMedia: () => ({ matches: systemDark, addEventListener: () => {} }),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    addEventListener: () => {},
    Element: FakeElement,
  })
  return {
    theme: () => root.dataset.theme,
    stored: () => storage.get(SITE_THEME_STORAGE_KEY) ?? null,
    clickToggle: () => clickHandler?.({ target: new FakeElement() }),
  }
}

describe("SITE_THEME_INIT_SCRIPT", () => {
  it("follows the system when nothing is stored", () => {
    expect(runInitScript({ stored: null, systemDark: true }).theme()).toBe("dark")
    expect(runInitScript({ stored: null, systemDark: false }).theme()).toBe("light")
  })

  it("prefers a stored choice and ignores unknown values", () => {
    expect(runInitScript({ stored: "light", systemDark: true }).theme()).toBe("light")
    expect(runInitScript({ stored: "sepia", systemDark: true }).theme()).toBe("dark")
  })

  it("toggles and saves the choice under the key Blume reads", () => {
    const page = runInitScript({ stored: null, systemDark: false })
    page.clickToggle()
    expect(page.theme()).toBe("dark")
    expect(page.stored()).toBe("dark")
  })
})
