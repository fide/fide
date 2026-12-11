import { describe, expect, it } from "vite-plus/test";

import { promptLinkAppPath } from "../promptLinks.ts";
import { buildPairingAppLink, readPairingAppLink } from "../remote.ts";

describe("Fide app links", () => {
  const pairingUrl = "https://host.example/pair#token=abc";

  it("builds fide pairing links and still reads stock T3 servers' t3code ones", () => {
    const appLink = buildPairingAppLink(pairingUrl);
    expect(appLink.startsWith("fide://pair?")).toBe(true);
    expect(readPairingAppLink(appLink.replace("fide:", "t3code:"))).toBe(pairingUrl);
  });

  it("opens prompt links only on Fide schemes", () => {
    expect(promptLinkAppPath("fide://new?prompt=hi")).toBe("/new?prompt=hi");
    expect(promptLinkAppPath("t3code://new?prompt=hi")).toBeNull();
  });
});
