import { expect, it, vi } from "vite-plus/test";
import { approvalUrl, confirmationCode } from "./approval";
import { desktopClerkNavigation } from "../lib/clerkNavigation";
import { createDesktopAuth, scheduleSessionCheck } from "./desktopAuth";

const origin = "https://fide.example";

it("sends only the public request identifier to browser approval", () => {
  const id = "0123abcd".repeat(8);
  expect(approvalUrl(origin, id)).toBe(origin + "/connect/device?frontend=" + id);
  expect(confirmationCode(id)).toBe("0123-ABCD");
  expect(confirmationCode("a".repeat(48))).toBeNull();
  expect(() => approvalUrl(origin, "invalid")).toThrow();
  expect(() => approvalUrl("http://fide.example", id)).toThrow();
});

it("uses HttpOnly cookies with the desktop header and never writes localStorage", async () => {
  const storage = { getItem: vi.fn(), setItem: vi.fn() };
  const calls: {
    url: string;
    credentials: RequestCredentials | undefined;
    header: string | null;
  }[] = [];
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    expect(headers.has("better-auth-cookie")).toBe(false);
    calls.push({
      url: String(url),
      credentials: init.credentials,
      header: headers.get("x-fide-client"),
    });
    if (String(url).endsWith("/get-session") && init.credentials === "include") {
      return Response.json({ session: { id: "desktop" }, user: { id: "member" } });
    }
    return Response.json({});
  });
  try {
    const client = createDesktopAuth(origin);
    await client.$fetch("/frontend/poll", { method: "POST", body: {} });
    const reloaded = createDesktopAuth(origin);
    expect((await reloaded.getSession()).data?.session.id).toBe("desktop");
    await reloaded.signOut();
    expect(calls).toEqual([
      {
        url: "https://fide.example/fide/api/auth/t3/frontend/poll",
        credentials: "include",
        header: "t3-desktop",
      },
      {
        url: "https://fide.example/fide/api/auth/t3/get-session",
        credentials: "include",
        header: "t3-desktop",
      },
      {
        url: "https://fide.example/fide/api/auth/t3/sign-out",
        credentials: "include",
        header: "t3-desktop",
      },
    ]);
    expect(storage.setItem).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps T3 sign-out in the renderer while forwarding other Clerk navigations", () => {
  const windowNavigate = vi.fn();
  const { routerPush, routerReplace, afterSignOutUrl, afterMultiSessionSingleSignOutUrl } =
    desktopClerkNavigation;
  routerPush(afterSignOutUrl, { windowNavigate });
  routerReplace(afterMultiSessionSingleSignOutUrl, { windowNavigate });
  expect(windowNavigate).not.toHaveBeenCalled();
  routerPush("/approve-agent", { windowNavigate });
  expect(windowNavigate).toHaveBeenCalledExactlyOnceWith("/approve-agent");
});

it("rechecks a long session at its renewed expiry and cancels on sign-out", () => {
  vi.useFakeTimers({ now: 0 });
  try {
    const day = 86_400_000;
    const refetch = vi.fn(async () => undefined);
    const cancel = scheduleSessionCheck(90 * day, refetch);
    vi.advanceTimersByTime(30 * day);
    cancel();
    scheduleSessionCheck(120 * day, refetch);
    vi.advanceTimersByTime(90 * day - 1);
    expect(refetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refetch).toHaveBeenCalledTimes(1);
    const signOut = scheduleSessionCheck(121 * day, refetch);
    signOut();
    vi.advanceTimersByTime(day);
    expect(refetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
