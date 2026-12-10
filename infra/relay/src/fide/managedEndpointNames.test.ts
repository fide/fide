import { describe, expect, it } from "@effect/vitest";

import { managedEndpointHostname, managedEndpointTunnelName } from "../deploymentConfig.ts";
import { matchesStageAndZone } from "./managedEndpointNames.ts";

const KEY_A = "cb539f159fae9c65";
const KEY_B = "0a1b2c3d4e5f6789";

const names = (namespace: string, baseDomain: string, key: string) => ({
  hostname: managedEndpointHostname(namespace, baseDomain, key),
  tunnelName: managedEndpointTunnelName(namespace, key),
});

describe("matchesStageAndZone", () => {
  it("keeps a moved allocation's names hashed from its first subject", () => {
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        names("dev", "fide.run", KEY_A),
      ),
    ).toBe(true);
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        names("dev", "fide.run", KEY_B),
      ),
    ).toBe(true);
  });

  it("handles hyphenated and truncated long stage prefixes", () => {
    const longStage = "preview-branch-with-a-very-long-name-that-gets-truncated-at-63-chars";
    expect(
      matchesStageAndZone(
        { namespace: "pr-12", baseDomain: "fide.run" },
        names("pr-12", "fide.run", KEY_A),
      ),
    ).toBe(true);
    expect(
      matchesStageAndZone(
        { namespace: longStage, baseDomain: "fide.run" },
        names(longStage, "fide.run", KEY_A),
      ),
    ).toBe(true);
  });

  it("rejects names from another stage or zone", () => {
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        names("dev", "lobstah.fun", KEY_A),
      ),
    ).toBe(false);
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        names("prod", "fide.run", KEY_A),
      ),
    ).toBe(false);
  });

  it("rejects mismatched hostname and tunnel keys or malformed names", () => {
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        {
          hostname: managedEndpointHostname("dev", "fide.run", KEY_A),
          tunnelName: managedEndpointTunnelName("dev", KEY_B),
        },
      ),
    ).toBe(false);
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        {
          hostname: "dev-cb539f15.fide.run",
          tunnelName: "t3coderelay-managedendpoint-dev-cb539f15",
        },
      ),
    ).toBe(false);
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        {
          hostname: "dev-.fide.run",
          tunnelName: "t3coderelay-managedendpoint-dev-",
        },
      ),
    ).toBe(false);
    expect(
      matchesStageAndZone(
        { namespace: "dev", baseDomain: "fide.run" },
        {
          hostname: "nodot",
          tunnelName: "nohyphen",
        },
      ),
    ).toBe(false);
  });
});
