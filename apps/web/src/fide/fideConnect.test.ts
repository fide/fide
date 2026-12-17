import {
  buildConnectAuthorizeRequestUrl,
  readConnectAuthorizeRequest,
} from "@t3tools/shared/connectAuth";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  authorizeCliRequest,
  chooseConnectTarget,
  frontendConfirmationCode,
  isWellFormedDeviceUserCode,
  readDeviceUserCode,
} from "./fideConnect";

// The stock CLI builds the URL this page receives, so the request goes through its builder.
function cliRequest(input: { state: string; challenge: string; loopbackPort: number }) {
  const url = buildConnectAuthorizeRequestUrl({ hostedAppUrl: "https://fide.work", ...input });
  const request = readConnectAuthorizeRequest(new URL(url));
  if (!request) throw new Error("The CLI's own URL did not parse.");
  return request;
}

const target = { workspacePublicId: "ws-1", accessMode: "shared" } as const;

describe("authorizeCliRequest", () => {
  it("approves with the CLI's challenge and returns the loopback callback it waits on", async () => {
    const request = cliRequest({
      state: "s t/a+te",
      challenge: "challenge-1",
      loopbackPort: 34338,
    });
    const approvePkce = vi.fn(async () => ({ code: "code=1&x" }));

    const callbackUrl = await authorizeCliRequest(approvePkce, request, target);

    expect(approvePkce).toHaveBeenCalledExactlyOnceWith({
      codeChallenge: "challenge-1",
      redirectUri: "http://127.0.0.1:34338/callback",
      workspacePublicId: "ws-1",
      accessMode: "shared",
    });
    const callback = new URL(callbackUrl);
    expect(`${callback.origin}${callback.pathname}`).toBe("http://127.0.0.1:34338/callback");
    expect(callback.searchParams.get("code")).toBe("code=1&x");
    expect(callback.searchParams.get("state")).toBe("s t/a+te");
  });

  it("does not redirect when the backend refuses", async () => {
    const request = cliRequest({ state: "state-1", challenge: "challenge-1", loopbackPort: 34338 });
    const refusal = new Error("Redirect URI is not allowed for the CLI client.");

    await expect(authorizeCliRequest(() => Promise.reject(refusal), request, target)).rejects.toBe(
      refusal,
    );
  });

  it.each(["state", "challenge", "port"])("rejects a link missing %s", (missing) => {
    const url = new URL(
      buildConnectAuthorizeRequestUrl({
        hostedAppUrl: "https://fide.work",
        state: "state-1",
        challenge: "challenge-1",
        loopbackPort: 34338,
      }),
    );
    const params = new URLSearchParams(url.hash.slice(1));
    params.delete(missing);
    url.hash = params.toString();

    expect(readConnectAuthorizeRequest(url)).toBeNull();
  });
});

describe("chooseConnectTarget", () => {
  const personal = { publicId: "ws-personal", role: "owner" } as const;
  const team = { publicId: "ws-team", role: "member" } as const;
  const workspaces = [personal, team];

  it("starts in the active workspace", () => {
    expect(chooseConnectTarget(workspaces, "ws-team", null, "personal")).toEqual({
      workspace: team,
      accessMode: "personal",
    });
  });

  it("keeps Shared for an owner", () => {
    expect(chooseConnectTarget(workspaces, "ws-team", "ws-personal", "shared")).toEqual({
      workspace: personal,
      accessMode: "shared",
    });
  });

  it("limits a member to Personal", () => {
    expect(chooseConnectTarget(workspaces, "ws-team", "ws-team", "shared").accessMode).toBe(
      "personal",
    );
  });

  it("returns to the active workspace when the selection is gone, and has none without any", () => {
    expect(chooseConnectTarget(workspaces, "ws-team", "ws-removed", "personal").workspace).toBe(
      team,
    );
    expect(chooseConnectTarget([], null, null, "personal")).toEqual({
      workspace: null,
      accessMode: "personal",
    });
  });
});

describe("readDeviceUserCode", () => {
  it("reads the code from the CLI's verification_uri_complete", () => {
    expect(
      readDeviceUserCode(new URL("https://fide.work/connect/device?user_code=BCDF-GHJK")),
    ).toBe("BCDF-GHJK");
  });

  it("is empty at the bare verification_uri, where the person types the code", () => {
    expect(readDeviceUserCode(new URL("https://fide.work/connect/device"))).toBe("");
  });
});

describe("isWellFormedDeviceUserCode", () => {
  it.each(["BCDF-GHJK", "bcdfghjk", " bcdf ghjk ", "BC-DF-GH-JK"])("accepts %j", (input) => {
    expect(isWellFormedDeviceUserCode(input)).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["too short", "BCDF-GHJ"],
    ["too long", "BCDF-GHJKL"],
    ["a vowel", "BCDF-GHJA"],
    ["a digit", "BCDF-GHJ1"],
    ["another separator", "BCDF_GHJK"],
  ])("rejects %s", (_name, input) => {
    expect(isWellFormedDeviceUserCode(input)).toBe(false);
  });
});

it("shows a comparison code only for complete desktop requests", () => {
  expect(frontendConfirmationCode("ab12cd34" + "0".repeat(56))).toBe("AB12-CD34");
  expect(frontendConfirmationCode("AB12-CD34")).toBeNull();
  expect(frontendConfirmationCode("a".repeat(48))).toBeNull();
});
