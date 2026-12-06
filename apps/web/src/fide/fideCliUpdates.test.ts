import type { ExecutionEnvironmentPlatform, ServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type FideCliFeedState,
  fetchFideCliFeed,
  fideCliFeedFileName,
  fideServerUpdateTarget,
  parseFideCliFeed,
  resolveTargetServerVersion,
} from "./fideCliUpdates";

const VERSION = "0.0.0-2026-11-28-0158-UTC";

const platform = (
  os: ExecutionEnvironmentPlatform["os"],
  arch: ExecutionEnvironmentPlatform["arch"],
): ExecutionEnvironmentPlatform => ({ os, arch });

const config = (fideServer: boolean, serverPlatform = platform("linux", "x64")) =>
  ({
    environment: {
      platform: serverPlatform,
      capabilities: fideServer ? { fideServer } : {},
    },
  }) as unknown as Pick<ServerConfig, "environment">;

const answering = (status: number, body = "") =>
  (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("Fide CLI release feeds", () => {
  it("maps each server platform to the feed release:cli writes", () => {
    expect(fideCliFeedFileName(platform("linux", "x64"))).toBe("latest-linux.yml");
    expect(fideCliFeedFileName(platform("linux", "arm64"))).toBe("latest-linux-arm64.yml");
    expect(fideCliFeedFileName(platform("darwin", "arm64"))).toBe("latest-mac.yml");
    expect(fideCliFeedFileName(platform("windows", "x64"))).toBe("latest.yml");
    expect(fideCliFeedFileName(platform("windows", "arm64"))).toBe("latest.yml");
    expect(fideCliFeedFileName(platform("linux", "other"))).toBeNull();
    expect(fideCliFeedFileName(platform("unknown", "x64"))).toBeNull();
  });

  it("reads the version line and rejects anything else", () => {
    expect(parseFideCliFeed(`version: ${VERSION}\n`)).toBe(VERSION);
    expect(parseFideCliFeed("")).toBeNull();
    expect(parseFideCliFeed("version: not-a-version\n")).toBeNull();
  });

  it("reports the feed's version, or why it could not be read", async () => {
    expect(
      await fetchFideCliFeed("latest-linux.yml", answering(200, `version: ${VERSION}\n`)),
    ).toEqual({ status: "available", version: VERSION });
    expect(await fetchFideCliFeed("latest-mac.yml", answering(404))).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("No Fide release is published"),
    });
    expect(await fetchFideCliFeed("latest-linux.yml", answering(503))).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("answered 503"),
    });
    expect(await fetchFideCliFeed("latest-linux.yml", answering(200, "garbage"))).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("names no version"),
    });
    const unreachable = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await fetchFideCliFeed("latest-linux.yml", unreachable)).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("Couldn't reach"),
    });
  });
});

describe("resolveTargetServerVersion", () => {
  const feeds = (state: FideCliFeedState) => new Map([["latest-linux.yml", state]]);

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
