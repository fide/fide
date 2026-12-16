const FIDE_OAUTH_POPUP_COOKIE = "fide_oauth_popup";
const POPUP_WINDOW_NAME = "fide-gateway-oauth";
const POPUP_POLL_INTERVAL_MS = 400;
const FOCUS_REFRESH_DEBOUNCE_MS = 500;

export interface OAuthPopupWindowLike {
  readonly closed: boolean;
  location: { href: string };
  focus?: () => void;
  close: () => void;
}

/**
 * Derive the shared registrable cookie domain (e.g. `.fide.work` for `fide.work` or `dev.fide.work`)
 * so `gateway(-dev).fide.work` sees the short-lived popup hint cookie. Returns `null` for localhost/IPs.
 */
export function sharedOAuthPopupCookieDomain(hostname: string): string | null {
  const lower = hostname.trim().toLowerCase();
  if (!lower || lower === "localhost" || lower.includes(":") || /^\d+(?:\.\d+)*$/.test(lower)) {
    return null;
  }
  const labels = lower.split(".");
  if (labels.length < 2) return null;
  return `.${labels.slice(-2).join(".")}`;
}

export function isSafeOAuthAuthorizationUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "[::1]")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildOAuthPopupCookieHeader(loc: Pick<Location, "hostname" | "protocol">): string {
  const domain = sharedOAuthPopupCookieDomain(loc.hostname);
  const secure = loc.protocol === "https:" ? "; Secure" : "";
  return `${FIDE_OAUTH_POPUP_COOKIE}=1; Path=/; Max-Age=600; SameSite=Lax${domain ? `; Domain=${domain}` : ""}${secure}`;
}

export function setOAuthPopupCookie(
  doc: Pick<Document, "cookie"> = document,
  loc: Pick<Location, "hostname" | "protocol"> = window.location,
): void {
  doc.cookie = buildOAuthPopupCookieHeader(loc);
}

export function openBlankOAuthPopup(
  win: Pick<Window, "open" | "screenX" | "screenY" | "outerWidth" | "outerHeight"> = window,
): OAuthPopupWindowLike | null {
  const width = 600;
  const height = 720;
  const left = Math.max(0, Math.round(win.screenX + (win.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(win.screenY + (win.outerHeight - height) / 2));
  const features = `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`;
  return win.open("", POPUP_WINDOW_NAME, features) as OAuthPopupWindowLike | null;
}

export interface WatchOAuthPopupOptions {
  readonly popup: OAuthPopupWindowLike;
  readonly startedWorkspaceId: string;
  readonly getActiveWorkspaceId: () => string | null;
  readonly onFocusRefresh: () => void;
  readonly onPopupClosed: () => void;
  readonly win?: Pick<
    Window,
    "addEventListener" | "removeEventListener" | "setInterval" | "clearInterval"
  >;
  readonly doc?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  readonly now?: () => number;
}

/**
 * Watches an open OAuth popup for close or window focus and notifies the caller only while
 * the user is still viewing the workspace that started the flow.
 */
export function watchOAuthPopup(options: WatchOAuthPopupOptions): () => void {
  const win = options.win ?? window;
  const doc = options.doc ?? document;
  const now = options.now ?? Date.now;
  let disposed = false;
  let lastFocusRefreshAt = 0;

  const isSameWorkspace = () =>
    !disposed && options.getActiveWorkspaceId() === options.startedWorkspaceId;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    win.clearInterval(pollTimer);
    win.removeEventListener("focus", handleFocusOrVisible);
    doc.removeEventListener("visibilitychange", handleVisibilityChange);
  };

  const checkClosed = (): boolean => {
    if (disposed) return true;
    if (!isSameWorkspace()) {
      cleanup();
      return true;
    }
    if (options.popup.closed) {
      cleanup();
      options.onPopupClosed();
      return true;
    }
    return false;
  };

  const handleFocusOrVisible = () => {
    if (checkClosed()) return;
    const ts = now();
    if (ts - lastFocusRefreshAt < FOCUS_REFRESH_DEBOUNCE_MS) return;
    lastFocusRefreshAt = ts;
    options.onFocusRefresh();
  };

  const handleVisibilityChange = () => {
    if (doc.visibilityState === "visible") {
      handleFocusOrVisible();
    }
  };

  const pollTimer = win.setInterval(() => {
    checkClosed();
  }, POPUP_POLL_INTERVAL_MS);

  win.addEventListener("focus", handleFocusOrVisible);
  doc.addEventListener("visibilitychange", handleVisibilityChange);

  return cleanup;
}
