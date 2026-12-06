import { describe, expect, it } from "vite-plus/test";

import { withoutT3Translations } from "@t3tools/shared/fide/i18nFilter";

import { loadTranslations } from "../i18n/initializeI18n";
import de from "../i18n/translations/de.json";

describe("withoutT3Translations", () => {
  it("drops translations that name T3 and keeps the rest", () => {
    const catalog = {
      a: "Öffne T3 Code.",
      b: "Führe `t3 connect` aus.",
      c: "Hallo",
      d: [["organization"], " verwaltet die Updates von T3 Code."],
    };
    expect(withoutT3Translations(catalog)).toEqual({ c: "Hallo" });
  });

  it("leaves German translations that name T3 Code out of the loaded catalog", async () => {
    const namesT3 = Object.entries(de)
      .filter(([, value]) => JSON.stringify(value).includes("T3 Code"))
      .map(([key]) => key);
    expect(namesT3.length).toBeGreaterThan(0);

    const loaded = await loadTranslations("de");
    expect(Object.keys(loaded as object).length).toBeGreaterThan(0);
    for (const key of namesT3) expect(loaded).not.toHaveProperty(key);
  });
});
