import { createAuthClient } from "better-auth/react";

export function createDesktopAuth(origin: string) {
  // Keep the Fide session in Electron's OS-encrypted HttpOnly cookie jar rather than renderer storage.
  return createAuthClient({
    baseURL: new URL("/fide/api/auth/t3", origin).href,
    fetchOptions: {
      credentials: "include",
      headers: { "X-Fide-Client": "t3-desktop" },
    },
  });
}
