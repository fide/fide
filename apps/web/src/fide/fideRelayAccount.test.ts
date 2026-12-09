import { createManagedRelaySession } from "@t3tools/client-runtime/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import { cloudApi } from "./convexApi";
import {
  createFideRelayAccount,
  fideAccountId,
  fideRelayAccountId,
  fideRelayUserId,
  mintFideRelayToken,
} from "./fideRelayAccount";

const signedIn = {
  sessionPending: false,
  sessionFailed: false,
  userId: "user-1",
  convexLoading: false,
  convexAuthenticated: true,
};

// Shaped like `relayToken.mint`'s RS256 JWT; the managed relay session reads only `exp`.
function relayJwt(expiresAtSeconds: number): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  return `${encode({ alg: "RS256" })}.${encode({ sub: "user-1", aud: "fide-relay", exp: expiresAtSeconds })}.c2ln`;
}

describe("fideAccountId", () => {
  it.each([
    ["the session is loading", { ...signedIn, sessionPending: true }, undefined],
    ["the session read failed", { ...signedIn, sessionFailed: true }, undefined],
    ["Convex has not authenticated yet", { ...signedIn, convexLoading: true }, undefined],
    ["there is no session", { ...signedIn, userId: null, convexAuthenticated: false }, null],
    ["Convex rejects the session", { ...signedIn, convexAuthenticated: false }, null],
    ["Convex authenticates the session", signedIn, "user-1"],
  ] as const)("is %s", (_label, snapshot, expected) => {
    expect(fideAccountId(snapshot)).toBe(expected);
  });
});

describe("fideRelayUserId", () => {
  it.each([
    ["the session is loading", { ...signedIn, sessionPending: true }, undefined],
    ["there is no session", { ...signedIn, userId: null, convexAuthenticated: false }, null],
    [
      "Convex refuses a session that has a user",
      { ...signedIn, convexAuthenticated: false },
      undefined,
    ],
    ["Convex authenticates the session", signedIn, "user-1"],
  ] as const)("is %s", (_label, snapshot, expected) => {
    expect(fideRelayUserId(snapshot)).toBe(expected);
  });
});

describe("fideRelayAccountId", () => {
  it.each([
    ["the user is not known", undefined, "ws-1", undefined],
    ["the workspace list has not loaded", "user-1", undefined, undefined],
    ["the user is signed out", null, "ws-1", null],
    ["the user is signed out before the workspace list loads", null, undefined, null],
    ["the user has no workspace", "user-1", null, null],
    ["the user is signed in to a workspace", "user-1", "ws-1", "ws-1:user-1"],
  ] as const)("is %s", (_label, userId, workspacePublicId, expected) => {
    expect(fideRelayAccountId(userId, workspacePublicId)).toBe(expected);
  });
});

describe("mintFideRelayToken", () => {
  it("returns the minted token and lets a failed mint surface", async () => {
    const action = vi.fn(async () => ({
      token: "relay-token",
      expiresIn: 900,
      expiresAt: 900_000,
    }));
    const convex = { action } as unknown as Parameters<typeof mintFideRelayToken>[0];

    await expect(mintFideRelayToken(convex, "ws-1")).resolves.toBe("relay-token");
    expect(action).toHaveBeenCalledExactlyOnceWith(cloudApi.relayToken.mint, {
      workspacePublicId: "ws-1",
    });

    action.mockRejectedValueOnce(new Error("Unauthenticated"));
    await expect(mintFideRelayToken(convex, "ws-1")).rejects.toThrow("Unauthenticated");
  });
});

describe("relay token refresh", () => {
  it.effect("reuses a minted token, then mints a new one before the old one expires", () =>
    Effect.gen(function* () {
      const tokens = [relayJwt(900), relayJwt(1_800)];
      const mint = vi.fn(async () => tokens[mint.mock.calls.length - 1]!);
      const session = createManagedRelaySession({ accountId: "user-1", readClerkToken: mint });

      expect(yield* session.readClerkToken()).toBe(tokens[0]);
      yield* TestClock.adjust("10 minutes");
      expect(yield* session.readClerkToken()).toBe(tokens[0]);
      expect(mint).toHaveBeenCalledTimes(1);

      yield* TestClock.adjust("296 seconds");
      expect(yield* session.readClerkToken()).toBe(tokens[1]);
      expect(mint).toHaveBeenCalledTimes(2);
    }),
  );
});

describe("createFideRelayAccount", () => {
  function setup() {
    const calls: string[] = [];
    const activations: Array<{
      accountId: string;
      readToken: () => Promise<string | null>;
    }> = [];
    let notifyActivation: () => void = () => {};
    const cleanedUp = Promise.withResolvers<void>();
    const readToken = vi.fn(async (workspacePublicId: string) => `minted-${workspacePublicId}`);
    const account = createFideRelayAccount({
      handlers: {
        deactivate: () => calls.push("deactivate"),
        detach: () => calls.push("detach"),
        cleanUp: async () => {
          calls.push("cleanUp");
          cleanedUp.resolve();
        },
      },
      activate: (accountId, read) => {
        activations.push({ accountId, readToken: read });
        notifyActivation();
      },
      readToken,
    });
    async function activation(count: number) {
      while (activations.length < count) {
        await new Promise<void>((resolve) => {
          notifyActivation = resolve;
        });
      }
      return activations[count - 1]!;
    }
    return { account, calls, readToken, activation, cleanedUp: cleanedUp.promise };
  }

  it("ignores an account that is not known yet", () => {
    const { account, calls } = setup();
    const detach = account.attach();

    account.publish(undefined, "ws-1");
    account.publish("user-1", undefined);
    detach();

    expect(calls).toEqual(["detach"]);
  });

  it("activates a signed-in account in its workspace with a reader that mints for that workspace", async () => {
    const { account, activation, readToken } = setup();
    const detach = account.attach();

    account.publish("user-1", "ws-1");

    const { accountId, readToken: read } = await activation(1);
    expect(accountId).toBe("ws-1:user-1");
    await expect(read()).resolves.toBe("minted-ws-1");
    expect(readToken).toHaveBeenCalledExactlyOnceWith("ws-1");
    detach();
  });

  it("replaces the session on a workspace switch and mints for the new workspace", async () => {
    const { account, calls, activation, readToken } = setup();
    const detach = account.attach();
    account.publish("user-1", "ws-1");
    const first = await activation(1);

    account.publish("user-1", "ws-2");
    const second = await activation(2);

    expect(second.accountId).toBe("ws-2:user-1");
    expect(calls).toEqual(["deactivate", "cleanUp"]);
    await expect(second.readToken()).resolves.toBe("minted-ws-2");
    // A session never starts minting for a workspace it was not activated for.
    await expect(first.readToken()).resolves.toBe("minted-ws-1");
    expect(readToken.mock.calls).toEqual([["ws-2"], ["ws-1"]]);
    detach();
  });

  it("does not replace the session when the same workspace is published again", async () => {
    const { account, calls, activation } = setup();
    const detach = account.attach();
    account.publish("user-1", "ws-1");
    await activation(1);

    account.publish("user-1", "ws-1");
    account.publish("user-1", undefined);

    expect(calls).toEqual([]);
    detach();
  });

  it("skips minting while auth is unavailable without cleaning up, then resumes when auth returns", async () => {
    const { account, calls, activation, readToken } = setup();
    const detach = account.attach();
    account.publish("user-1", "ws-1");
    const { readToken: read } = await activation(1);

    account.publish(undefined, "ws-1");
    await expect(read()).resolves.toBeNull();
    expect(readToken).not.toHaveBeenCalled();
    expect(calls).toEqual([]);

    account.publish("user-1", "ws-1");
    await expect(read()).resolves.toBe("minted-ws-1");
    expect(readToken).toHaveBeenCalledExactlyOnceWith("ws-1");
    detach();
  });

  it("deactivates and cleans up when the account signs out", async () => {
    const { account, calls, activation, cleanedUp } = setup();
    const detach = account.attach();
    account.publish("user-1", "ws-1");
    await activation(1);

    account.publish(null, undefined);
    await cleanedUp;

    expect(calls).toEqual(["deactivate", "cleanUp"]);
    detach();
  });
});
