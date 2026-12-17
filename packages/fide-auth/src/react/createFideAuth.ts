import type { SocialProviderId } from "./FideSignInForm";
import { convexClient, crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import type { BetterAuthClientPlugin } from "better-auth/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { ConvexReactClient } from "convex/react";

import { inviteTokenFromSearch } from "../inviteLink";

export interface FideAuthOptions {
  /** The Fide Convex deployment URL, such as `https://example.convex.cloud`. */
  readonly convexUrl: string;
  /**
   * Absolute URL where the host serves Fide's Better Auth routes, such as
   * `https://app.example/api/auth`. The host proxies it to the Fide backend.
   */
  readonly authBaseUrl: string;
  /**
   * Keeps the session in local storage (or in memory with "memory") and sends it in a header instead of a cookie. Set it when
   * the app runs on another origin than `authBaseUrl`, such as a desktop app, where the browser
   * would not send `authBaseUrl`'s cookies. The backend must list the app's origin in its trusted
   * origins.
   */
  readonly crossDomain?: boolean | "memory";
}

/**
 * Lets `ConvexBetterAuthProvider` refresh `useSession()` after exchanging a `?ott=` OAuth
 * callback token on same-origin web hosts (where `crossDomainClient()` is omitted so sessions
 * stay in HttpOnly cookies rather than local storage).
 */
export function sameOriginSessionSignalClient(): BetterAuthClientPlugin {
  return {
    id: "fide-same-origin-session-signal",
    getActions: (_, $store) => ({
      updateSession: () => {
        $store.notify("$sessionSignal");
      },
    }),
  };
}

function createClients(options: FideAuthOptions) {
  // Other frontends in a shared desktop shell can read the same local storage.
  const memory = new Map<string, string>();
  const storage =
    options.crossDomain === "memory"
      ? {
          getItem: (key: string) => memory.get(key) ?? null,
          setItem: (key: string, value: string) => {
            memory.set(key, value);
          },
        }
      : undefined;
  return {
    convex: new ConvexReactClient(options.convexUrl),
    authClient: createAuthClient({
      baseURL: options.authBaseUrl,
      // Refetching /get-session on tab focus flips `session.isPending` back to true, which
      // unmounts open sign-in dialogs and wipes in-progress email OTP forms when users switch
      // tabs to copy a code.
      sessionOptions: { refetchOnWindowFocus: false },
      plugins: options.crossDomain
        ? [convexClient(), crossDomainClient(storage ? { storage } : {}), emailOTPClient()]
        : [convexClient(), sameOriginSessionSignalClient(), emailOTPClient()],
    }),
  };
}

export type FideAuth = ReturnType<typeof createClients>;
export type FideAuthClient = FideAuth["authClient"];

// Invite tokens read when the clients were created, keyed by them so the token is accepted once
// per page load across remounts.
const pendingInvites = new WeakMap<FideAuth, string>();

export function pendingInvite(auth: FideAuth) {
  return pendingInvites.get(auth);
}
export function hasPendingInvite(auth: FideAuth): boolean {
  return pendingInvites.has(auth);
}

export function takePendingInvite(auth: FideAuth): string | null {
  const token = pendingInvites.get(auth) ?? null;
  pendingInvites.delete(auth);
  return token;
}

/** Queues `token` to be accepted at the next sign-in, such as after switching accounts. */
export function restorePendingInvite(auth: FideAuth, token: string): void {
  pendingInvites.set(auth, token);
}

function requireAbsoluteUrl(value: unknown, name: keyof FideAuthOptions, example: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`createFideAuth: set ${name} to an absolute URL, such as ${example}.`);
  }
  const url = value.trim();
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
    throw new Error(`createFideAuth: ${name} must be an absolute http(s) URL, got "${url}".`);
  }
  return url;
}

export function parseFideAuthOptions(options: FideAuthOptions): FideAuthOptions {
  return {
    convexUrl: requireAbsoluteUrl(options.convexUrl, "convexUrl", "https://example.convex.cloud"),
    authBaseUrl: requireAbsoluteUrl(
      options.authBaseUrl,
      "authBaseUrl",
      "https://app.example/api/auth",
    ),
    ...(options.crossDomain ? { crossDomain: options.crossDomain } : {}),
  };
}

/**
 * Creates the Convex and Better Auth clients for one Fide backend. Call it once at module load,
 * before a router rewrites the URL: it reads any invite token from the current page address.
 */
export function createFideAuth(options: FideAuthOptions): FideAuth {
  const auth = createClients(parseFideAuthOptions(options));
  const token = inviteTokenFromSearch(window.location.search);
  if (token) pendingInvites.set(auth, token);
  return auth;
}

export const desktopSocial = new WeakMap<
  object,
  {
    start: (provider: SocialProviderId, link: boolean) => Promise<void>;
    clear: () => Promise<void>;
  }
>();
