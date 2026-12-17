import { crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export function createDesktopAuth(origin: string) {
  // Other frontends share the desktop origin. Never put the Fide session in renderer storage.
  const memory = new Map<string, string>();
  return createAuthClient({
    baseURL: new URL("/fide/api/auth/t3", origin).href,
    plugins: [
      crossDomainClient({
        storage: {
          getItem: (key) => memory.get(key) ?? null,
          setItem: (key, value) => {
            memory.set(key, value);
          },
        },
      }),
    ],
  });
}
