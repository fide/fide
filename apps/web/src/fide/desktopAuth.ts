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

// A rolling session can outlast the browser's signed 32-bit timeout limit.
export function scheduleSessionCheck(expiresAt: number, refetch: () => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    const remaining = expiresAt - Date.now();
    timer = setTimeout(
      () => {
        if (Date.now() < expiresAt) schedule();
        else void refetch();
      },
      Math.min(2_147_483_647, Math.max(0, remaining)),
    );
  }
  schedule();
  return () => clearTimeout(timer);
}
