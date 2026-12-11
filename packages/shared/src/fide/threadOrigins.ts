// Web builds use the same origin for reading as Copy thread uses for writing.
declare const __FIDE_THREAD_ORIGIN__: string | undefined;

export function threadPrefixes(stock: string, configured?: string) {
  const origins = new Set([stock, "https://fide.work", "https://dev.fide.work"]);
  if (configured) {
    const url = new URL(configured);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("VITE_HOSTED_APP_URL must be an HTTP(S) URL without credentials.");
    }
    origins.add(url.origin);
  }
  return [...origins].map((origin) => origin + "/threads/");
}

export const configuredThreadOrigin =
  typeof __FIDE_THREAD_ORIGIN__ === "undefined" ? undefined : __FIDE_THREAD_ORIGIN__;
