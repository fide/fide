// Text a translator wrote with T3 Code's names in it, such as "T3 Code" or a `t3` command.
const T3_TEXT = /\bT3\b|`t3[ `]/;

const mentionsT3 = (value: unknown): boolean =>
  typeof value === "string"
    ? T3_TEXT.test(value)
    : Array.isArray(value)
      ? value.some(mentionsT3)
      : typeof value === "object" && value !== null && Object.values(value).some(mentionsT3);

/**
 * Drops loaded translations that still name T3, so those messages fall back to the English text,
 * which the build rewrites. Upstream's `translations/*.json` stay unedited in source.
 */
export function withoutT3Translations(catalog: unknown): Record<string, unknown> {
  if (typeof catalog !== "object" || catalog === null || Array.isArray(catalog)) {
    throw new TypeError("A translation catalog must be a JSON object.");
  }
  return Object.fromEntries(Object.entries(catalog).filter(([, value]) => !mentionsT3(value)));
}
