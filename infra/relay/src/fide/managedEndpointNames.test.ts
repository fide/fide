import { describe, expect, it } from "@effect/vitest";

import { matchesStageAndZone } from "./managedEndpointNames.ts";

const names = (stage: string, zone: string, hash: string) => ({
  hostname: `${stage}-${hash}.${zone}`,
  tunnelName: `t3coderelay-managedendpoint-${stage}-${hash}`,
});

describe("matchesStageAndZone", () => {
  it("keeps a moved allocation's names hashed from its first subject", () => {
    expect(
      matchesStageAndZone(
        names("dev", "fide.run", "cb539f15"),
        names("dev", "fide.run", "0a1b2c3d"),
      ),
    ).toBe(true);
  });

  it("rejects names from another stage or zone", () => {
    expect(
      matchesStageAndZone(
        names("dev", "lobstah.fun", "cb539f15"),
        names("dev", "fide.run", "cb539f15"),
      ),
    ).toBe(false);
    expect(
      matchesStageAndZone(
        names("prod", "fide.run", "cb539f15"),
        names("dev", "fide.run", "cb539f15"),
      ),
    ).toBe(false);
  });
});
