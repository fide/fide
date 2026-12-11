import { assert, describe, it } from "@effect/vitest";

import {
  stripDesktopOriginHeaders,
  type MainWindowRequestHeaderPolicy,
} from "../window/RemoteRequestHeaders.ts";

const policy: MainWindowRequestHeaderPolicy = {
  desktopOrigin: "fide://app",
  mainWebContentsId: 42,
  fideCloudHostname: "fide.work",
  isDevelopment: false,
};

const request = (url: string) => ({
  url,
  webContentsId: 42,
  frame: { parent: null },
  requestHeaders: { Origin: "fide://app", "Sec-Fetch-Site": "cross-site" },
});

describe("Fide Cloud request headers", () => {
  it("keeps the desktop Origin on sign-in requests to the Fide web app", () => {
    for (const url of [
      "https://fide.work/fide/api/auth/sign-in/email",
      "https://FIDE.WORK./fide/api/auth/get-session",
    ]) {
      assert.isUndefined(stripDesktopOriginHeaders(policy, request(url)));
    }
  });

  it("still strips the Origin for other hosts, including subdomains", () => {
    for (const url of ["https://relay.fide.work/ws", "https://fide.work.example/api"]) {
      assert.deepEqual(stripDesktopOriginHeaders(policy, request(url)), {});
    }
  });
});
