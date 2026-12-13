import type { ExecutionEnvironmentPlatform, ServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type FideCliFeedState,
  fetchFideCliFeed,
  fideCliChannel,
  fideServerUpdateTarget,
  resolveTargetServerVersion,
} from "./fideCliUpdates";

const VERSION = "0.1.17-nightly.20261212.12";

const platform = (
  os: ExecutionEnvironmentPlatform["os"],
  arch: ExecutionEnvironmentPlatform["arch"],
): ExecutionEnvironmentPlatform => ({ os, arch });

const config = (fideServer: boolean, serverPlatform = platform("linux", "x64")) =>
  ({
    environment: {
      platform: serverPlatform,
      serverVersion: VERSION,
      capabilities: fideServer ? { fideServer } : {},
    },
  }) as unknown as Pick<ServerConfig, "environment">;

const answering = (status: number, body = "") =>
  (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("Fide CLI release feeds", () => {
  it("uses the installed track on supported platforms", () => {
    const env = config(true).environment;
    expect(fideCliChannel(env)).toBe("nightly");
    expect(fideCliChannel({ ...env, serverVersion: "1.0.0" })).toBe("latest");
    expect(fideCliChannel({ ...env, platform: platform("darwin", "arm64") })).toBe("nightly");
    expect(fideCliChannel({ ...env, platform: platform("darwin", "x64") })).toBeNull();
    expect(fideCliChannel({ ...env, platform: platform("windows", "arm64") })).toBeNull();
  });

  it("reads migration metadata only from the selected public release", async () => {
    const releases = [
      { tag_name: "v1.2.3" },
      { tag_name: "v1.2.4-nightly.20261212.13", draft: true },
      { tag_name: "v" + VERSION, body: "<!-- fide-database-migration: 81 -->" },
    ];
    expect(await fetchFideCliFeed("nightly", answering(200, JSON.stringify(releases)))).toEqual({
      status: "available",
      version: VERSION,
      databaseMigration: 81,
    });
    expect(await fetchFideCliFeed("latest", answering(200, JSON.stringify(releases[0])))).toEqual({
      status: "available",
      version: "1.2.3",
    });
  });

  it("reports missing releases, bad responses and invalid data", async () => {
    expect(await fetchFideCliFeed("latest", answering(404))).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("No Fide stable"),
    });
    for (const response of [answering(503), answering(200, "garbage"), answering(200, "[]")]) {
      expect(await fetchFideCliFeed("nightly", response)).toMatchObject({ status: "failed" });
    }
  });
});

describe("resolveTargetServerVersion", () => {
  const feeds = (state: FideCliFeedState) => new Map([["nightly", state]] as const);

  it("keeps upstream's target for stock T3 servers whatever the feed says", () => {
    expect(
      resolveTargetServerVersion(config(false), "0.1.13", feeds({ status: "checking" })),
    ).toEqual({ status: "available", version: "0.1.13" });
  });

  it("gives Fide servers their feed's version and never upstream's", () => {
    expect(
      resolveTargetServerVersion(
        config(true),
        "0.1.13",
        feeds({ status: "available", version: VERSION }),
      ),
    ).toEqual({ status: "available", version: VERSION });
    expect(
      resolveTargetServerVersion(config(true), "0.1.13", feeds({ status: "checking" })),
    ).toEqual({ status: "checking" });
    expect(
      resolveTargetServerVersion(
        config(true),
        "0.1.13",
        feeds({ status: "failed", reason: "offline" }),
      ),
    ).toEqual({ status: "failed", reason: "offline" });
  });

  it("treats a Fide server whose feed nothing has polled yet as still checking", () => {
    expect(resolveTargetServerVersion(config(true), "0.1.13", new Map())).toEqual({
      status: "checking",
    });
  });

  it("fails for a Fide server on a platform Fide builds nothing for", () => {
    expect(
      resolveTargetServerVersion(config(true, platform("linux", "other")), "0.1.13", new Map()),
    ).toEqual({ status: "failed", reason: "Fide publishes no server build for Linux." });
  });
});

describe("fideServerUpdateTarget", () => {
  it("uses the given version as is when the caller passes no feeds", () => {
    expect(fideServerUpdateTarget(config(true), VERSION, undefined)).toEqual({
      status: "available",
      version: VERSION,
    });
  });

  it("resolves Fide servers from feeds when the caller passes them", () => {
    expect(fideServerUpdateTarget(config(true), "0.1.13", new Map())).toEqual({
      status: "checking",
    });
  });
});
