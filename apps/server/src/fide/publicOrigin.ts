// Sandbox reverse proxies terminate TLS without forwarding `X-Forwarded-Proto: https`
// (E2B keeps the public host; Fly.io Sprites rewrites `Host` to `relay.sprites.dev`),
// so sandbox servers identify their public HTTPS origin via `FIDE_PUBLIC_ORIGIN`.
function parsePublicHttpsOrigin(env: Readonly<Record<string, string | undefined>>): URL | null {
  const configured = env.FIDE_PUBLIC_ORIGIN?.trim();
  if (!configured) return null;
  try {
    const origin = new URL(configured);
    return origin.protocol === "https:" ? origin : null;
  } catch {
    return null;
  }
}

function hostnameOf(host: string): string {
  try {
    return new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return host.trim().toLowerCase();
  }
}

export function isPublicHttpsHost(
  host: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (!host) return false;
  const origin = parsePublicHttpsOrigin(env);
  if (!origin) return false;
  return host.trim().toLowerCase() === origin.host.toLowerCase();
}

export function applyPublicOrigin(
  url: URL,
  headers: Readonly<Record<string, string | undefined>>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): URL {
  if (headers["x-forwarded-proto"] === "https") return url;
  const host = headers.host?.trim();
  if (!host) return url;
  const origin = parsePublicHttpsOrigin(env);
  if (!origin) return url;
  const matchesPublicHost = host.toLowerCase() === origin.host.toLowerCase();
  const matchesSpritesProxy =
    origin.hostname.toLowerCase().endsWith(".sprites.app") &&
    hostnameOf(host) === "relay.sprites.dev";
  if (!matchesPublicHost && !matchesSpritesProxy) return url;
  return new URL(`${url.pathname}${url.search}`, origin);
}
