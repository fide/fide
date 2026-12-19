function parseHttpsUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || !URL.canParse(trimmed)) return null;
  const parsed = new URL(trimmed);
  return parsed.protocol === "https:" ? parsed.origin : null;
}

export const fideOrigin = parseHttpsUrl(import.meta.env.VITE_HOSTED_APP_URL);
export const fideConvexUrl = parseHttpsUrl(import.meta.env.VITE_CONVEX_URL);
