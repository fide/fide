const INVITE_PARAM = "fideInvite";

/**
 * A link that opens the host app at `origin` and accepts the invite once the visitor is signed
 * in. The host passes its own origin; the link must reach a page that runs invite acceptance.
 */
export function inviteLink(origin: string, token: string): string {
  const url = new URL("/", origin);
  url.searchParams.set(INVITE_PARAM, token);
  return url.toString();
}

export function inviteTokenFromSearch(search: string): string | null {
  return new URLSearchParams(search).get(INVITE_PARAM)?.trim() || null;
}

export function inviteTokenFromLink(link: string): string | null {
  const url = URL.parse(link);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
  return inviteTokenFromSearch(url.search);
}

export function searchWithoutInvite(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(INVITE_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

export function searchWithInvite(search: string, token: string): string {
  const params = new URLSearchParams(search);
  params.set(INVITE_PARAM, token);
  return `?${params.toString()}`;
}
