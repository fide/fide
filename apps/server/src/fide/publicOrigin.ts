// E2B's reverse proxy terminates TLS without forwarding `X-Forwarded-Proto: https`,
// so sandbox servers identify their public HTTPS host via `FIDE_PUBLIC_ORIGIN`.
export function isPublicHttpsHost(
  host: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const configured = env.FIDE_PUBLIC_ORIGIN?.trim();
  if (!configured || !host) return false;
  let origin: URL;
  try {
    origin = new URL(configured);
  } catch {
    return false;
  }
  return origin.protocol === "https:" && host.trim().toLowerCase() === origin.host.toLowerCase();
}
