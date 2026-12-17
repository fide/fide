import type { GatewayOAuthStartRequest } from "./gateway/GatewayAccountsTab";
import { isSafeOAuthAuthorizationUrl } from "./gateway/gatewayOAuthPopup";

import {
  pendingInvite,
  restorePendingInvite,
  takePendingInvite,
  type SocialProviderId,
  type FideAuth,
} from "@fide-work/auth/react";
import { ensureLocalApi } from "~/localApi";
import { fideCloudOrigin } from "./cloudConfig";

function store(kind: "account" | "gateway", value?: string | null) {
  const access = window.desktopBridge?.webLinks.authAttempt;
  if (!access) throw new Error("Desktop authorization is unavailable.");
  return access(kind, value);
}
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export function desktopSocialHandler(auth: FideAuth) {
  return {
    clear: async () => {
      completion = undefined;
      await Promise.all([store("account", null), store("gateway", null)]);
    },
    start: async (provider: SocialProviderId, link: boolean) => {
      const verifier = random();
      const challenge = hex(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
      );
      const attempt = random();
      const callback = new URL(window.location.protocol + "//app/auth/callback");
      callback.search = new URLSearchParams({ attempt, challenge }).toString();
      const input = {
        provider,
        callbackURL: callback.href,
        errorCallbackURL: callback.href,
        disableRedirect: true,
      };
      const client = auth.authClient;
      const session = await client.getSession();
      if (session.error || !!session.data !== link)
        throw new Error("Account changed. Retry sign-in.");
      const result = link ? await client.linkSocial(input) : await client.signIn.social(input);
      if (result.error || !result.data?.url) throw new Error("Could not start authorization.");
      const url = new URL(result.data.url);
      const host = {
        google: "accounts.google.com",
        github: "github.com",
        apple: "appleid.apple.com",
      }[provider];
      if (url.protocol !== "https:" || url.host !== host || url.username || url.password)
        throw new Error("Invalid provider URL.");
      await store(
        "account",
        JSON.stringify({
          attempt,
          verifier,
          provider,
          invite: pendingInvite(auth),
          origin: fideCloudOrigin(),
          user: session.data?.user.id,
          expires: Date.now() + 600000,
        }),
      );
      try {
        await ensureLocalApi().shell.openExternal(url.href);
      } catch (error) {
        await store("account", null);
        throw error;
      }
    },
  };
}

export async function completeDesktopOAuth(url: URL) {
  const { fideCloudAuth: auth } = await import("./cloudAuth");
  if (!auth || url.protocol !== window.location.protocol || url.host !== "app")
    throw new Error("Invalid return.");
  if (url.pathname === "/auth/gateway") return completeGatewayOAuth(auth, url);
  if (url.pathname !== "/auth/callback") throw new Error("Invalid callback.");
  const raw = await store("account");
  if (!raw) return;
  const pending = JSON.parse(raw) as {
    attempt: string;
    verifier: string;
    origin: string;
    expires: number;
    user?: string;
    provider: string;
    invite?: string;
  };
  if (pending.attempt !== url.searchParams.get("attempt")) return;
  await store("account", null);
  if (
    pending.expires <= Date.now() ||
    pending.origin !== fideCloudOrigin() ||
    url.searchParams.has("error")
  )
    throw new Error("Authorization expired or cancelled.");
  const client = auth.authClient;
  const session = await client.getSession();
  if (session.error || session.data?.user.id !== pending.user) throw new Error("Account changed.");
  if (pending.user) {
    const accounts = await client.listAccounts();
    if (
      !url.searchParams.has("linked") ||
      !accounts.data?.some((a) => a.providerId === pending.provider)
    )
      throw new Error("Account was not linked.");
    window.dispatchEvent(new Event("fide-account-linked"));
    return;
  }
  const code = url.searchParams.get("code");
  if (!code) throw new Error("Missing authorization code.");
  if (pending.invite) restorePendingInvite(auth, pending.invite);
  try {
    const result = await client.$fetch("/desktop/exchange", {
      method: "POST",
      body: { code, verifier: pending.verifier },
    });
    if (result.error) throw new Error("Authorization failed.");
  } catch (error) {
    if (pending.invite) takePendingInvite(auth);
    throw error;
  }
  client.$store.notify("$sessionSignal");
}

let completion: { state: string; finish: () => void } | undefined;
export async function startGatewayOAuth(request: GatewayOAuthStartRequest) {
  const { fideCloudAuth } = await import("./cloudAuth");
  const session = await fideCloudAuth?.authClient.getSession();
  const state = new URL(request.authorizationUrl).searchParams.get("state");
  const marker = window.location.protocol.slice(0, -1);
  if (
    !session?.data ||
    !state ||
    !request.privateKey ||
    state.split(".").at(-3) !== marker ||
    !isSafeOAuthAuthorizationUrl(request.authorizationUrl)
  )
    throw new Error("Gateway did not start a desktop authorization.");
  const { workspacePublicId, connectionId, redirectUri } = request;
  await store(
    "gateway",
    JSON.stringify({
      state,
      privateKey: request.privateKey,
      workspacePublicId,
      connectionId,
      redirectUri,
      origin: fideCloudOrigin(),
      session: session.data.session.id,
      expires: Date.now() + 600000,
    }),
  );
  completion = { state, finish: request.onCompleted };
  try {
    await ensureLocalApi().shell.openExternal(request.authorizationUrl);
  } catch (error) {
    completion = undefined;
    await store("gateway", null);
    throw error;
  }
}

async function completeGatewayOAuth(auth: FideAuth, url: URL) {
  const raw = await store("gateway");
  if (!raw) return;
  const pending = JSON.parse(raw) as {
    state: string;
    privateKey: JsonWebKey;
    workspacePublicId: string;
    connectionId: string;
    redirectUri: string;
    origin: string;
    session: string;
    expires: number;
  };
  const params = await decryptGatewayReturn(
    pending.privateKey,
    url.searchParams.get("result") ?? "",
  );
  if (pending.state !== params.get("state")) return;
  await store("gateway", null);
  const finish = completion?.state === pending.state ? completion.finish : undefined;
  completion = undefined;
  const session = await auth.authClient.getSession();
  if (
    pending.expires <= Date.now() ||
    pending.origin !== fideCloudOrigin() ||
    session.data?.session.id !== pending.session ||
    (!params.has("error") && !params.get("code"))
  )
    throw new Error("Authorization cancelled or expired.");
  const callback = new URL(pending.redirectUri);
  for (const key of ["state", "code", "iss", "error"]) {
    const value = params.get(key);
    if (value) callback.searchParams.set(key, value);
  }
  const { gatewayClient } = await import("./gateway/gatewayClient");
  const result = await gatewayClient.completeAccountConnectionOAuth(
    pending.workspacePublicId,
    pending.connectionId,
    { callbackUrl: callback.href },
  );
  if (!result.ok) throw new Error("Account connection failed.");
  const { refreshGatewayWorkspace } = await import("./gateway/gatewayQueries");
  refreshGatewayWorkspace(pending.workspacePublicId);
  finish?.();
}

export async function gatewayKeyPair() {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveKey",
  ]);
  return {
    publicKey: hex(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey))),
    privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey),
  };
}

async function decryptGatewayReturn(privateJwk: JsonWebKey, result: string) {
  const bytes = Uint8Array.from(atob(result), (c) => c.charCodeAt(0));
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const peer = await crypto.subtle.importKey("raw", bytes.slice(0, 65), curve, false, []);
  const secret = await crypto.subtle.importKey("jwk", privateJwk, curve, false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "ECDH", public: peer },
    secret,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(65, 77) },
    key,
    bytes.slice(77),
  );
  return new URLSearchParams(new TextDecoder().decode(plain));
}
