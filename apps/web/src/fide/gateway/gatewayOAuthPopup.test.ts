import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildOAuthPopupCookieHeader,
  isSafeOAuthAuthorizationUrl,
  sharedOAuthPopupCookieDomain,
  watchOAuthPopup,
} from "./gatewayOAuthPopup";

describe("gatewayOAuthPopup", () => {
  it("derives shared cookie domain for fide.work subdomains and omits it on localhost/IPs", () => {
    expect(sharedOAuthPopupCookieDomain("fide.work")).toBe(".fide.work");
    expect(sharedOAuthPopupCookieDomain("dev.fide.work")).toBe(".fide.work");
    expect(sharedOAuthPopupCookieDomain("localhost")).toBeNull();
    expect(sharedOAuthPopupCookieDomain("127.0.0.1")).toBeNull();
    expect(buildOAuthPopupCookieHeader({ hostname: "dev.fide.work", protocol: "https:" })).toBe(
      "fide_oauth_popup=1; Path=/; Max-Age=600; SameSite=Lax; Domain=.fide.work; Secure",
    );
    expect(buildOAuthPopupCookieHeader({ hostname: "localhost", protocol: "http:" })).toBe(
      "fide_oauth_popup=1; Path=/; Max-Age=600; SameSite=Lax",
    );
  });

  it("allows only HTTPS and loopback HTTP authorization URLs", () => {
    expect(
      isSafeOAuthAuthorizationUrl("https://github.com/login/oauth/authorize?client_id=1"),
    ).toBe(true);
    expect(isSafeOAuthAuthorizationUrl("http://localhost:8787/oauth")).toBe(true);
    expect(isSafeOAuthAuthorizationUrl("http://evil.example/oauth")).toBe(false);
    expect(isSafeOAuthAuthorizationUrl("javascript:alert(1)")).toBe(false);
  });

  it("refreshes on focus and popup close for the starting workspace, and ignores events after workspace switch", () => {
    vi.useFakeTimers();
    try {
      let activeWorkspaceId = "ws_a";
      let closed = false;
      const winListeners = new Map<string, () => void>();
      const docListeners = new Map<string, () => void>();
      const fakeWin = {
        addEventListener: (event: string, fn: EventListenerOrEventListenerObject) => {
          winListeners.set(event, fn as () => void);
        },
        removeEventListener: (event: string) => {
          winListeners.delete(event);
        },
        setInterval: (fn: () => void, ms: number) =>
          globalThis.setInterval(fn, ms) as unknown as number,
        clearInterval: (id: number) => globalThis.clearInterval(id),
      };
      const fakeDoc = {
        visibilityState: "visible" as DocumentVisibilityState,
        addEventListener: (event: string, fn: EventListenerOrEventListenerObject) => {
          docListeners.set(event, fn as () => void);
        },
        removeEventListener: (event: string) => {
          docListeners.delete(event);
        },
      };

      const onFocusRefresh = vi.fn();
      const onPopupClosed = vi.fn();
      let nowMs = 1_000;
      const stop = watchOAuthPopup({
        popup: {
          get closed() {
            return closed;
          },
          location: { href: "" },
          close: vi.fn(),
        },
        startedWorkspaceId: "ws_a",
        getActiveWorkspaceId: () => activeWorkspaceId,
        onFocusRefresh,
        onPopupClosed,
        win: fakeWin,
        doc: fakeDoc,
        now: () => nowMs,
      });

      // Window focus triggers refresh while still on ws_a.
      winListeners.get("focus")?.();
      expect(onFocusRefresh).toHaveBeenCalledTimes(1);

      // Switching workspace suppresses any subsequent focus or close refresh.
      activeWorkspaceId = "ws_b";
      nowMs += 2_000;
      closed = true;
      vi.advanceTimersByTime(500);
      expect(onFocusRefresh).toHaveBeenCalledTimes(1);
      expect(onPopupClosed).not.toHaveBeenCalled();
      expect(winListeners.size).toBe(0);
      stop();

      // Second flow completes while still on ws_b -> invokes onPopupClosed once.
      closed = false;
      const onPopupClosed2 = vi.fn();
      const onFocusRefresh2 = vi.fn();
      watchOAuthPopup({
        popup: {
          get closed() {
            return closed;
          },
          location: { href: "" },
          close: vi.fn(),
        },
        startedWorkspaceId: "ws_b",
        getActiveWorkspaceId: () => activeWorkspaceId,
        onFocusRefresh: onFocusRefresh2,
        onPopupClosed: onPopupClosed2,
        win: fakeWin,
        doc: fakeDoc,
        now: () => nowMs,
      });
      closed = true;
      vi.advanceTimersByTime(500);
      expect(onPopupClosed2).toHaveBeenCalledTimes(1);
      expect(winListeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
