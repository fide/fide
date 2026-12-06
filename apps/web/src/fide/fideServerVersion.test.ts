import type { ServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../i18n/messages";
import { resolveVersionMismatch } from "../versionSkew";
import { fideVersionComparison } from "./fideServerVersion";

const older = "0.0.0-2026-11-28-1730-UTC";
const newer = "0.0.0-2026-11-29-0105-UTC";

const configWith = (fideServer: boolean | undefined) =>
  ({
    environment: { capabilities: fideServer === undefined ? {} : { fideServer } },
  }) as unknown as Pick<ServerConfig, "environment">;

describe("Fide server version comparison", () => {
  it("compares prerelease timestamps only for servers that advertise fideServer", () => {
    expect(fideVersionComparison(configWith(true))).toEqual({ comparePrerelease: true });
    expect(fideVersionComparison(configWith(undefined))).toEqual({ comparePrerelease: false });
    expect(fideVersionComparison(null)).toEqual({ comparePrerelease: false });
  });

  it("reports an older Fide build as behind a newer one", () => {
    expect(resolveVersionMismatch(older, newer, m, { comparePrerelease: true })).toMatchObject({
      serverVersion: older,
      clientVersion: newer,
    });
  });

  it("does not report matching or newer Fide builds", () => {
    const options = { comparePrerelease: true };
    expect(resolveVersionMismatch(newer, newer, m, options)).toBeNull();
    expect(resolveVersionMismatch(newer, older, m, options)).toBeNull();
  });

  it("keeps upstream's core-only comparison when the option is off", () => {
    expect(resolveVersionMismatch(older, newer, m)).toBeNull();
    expect(resolveVersionMismatch("0.1.12", "0.1.13", m)).not.toBeNull();
  });
});
