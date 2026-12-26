import { afterEach, expect, it, vi } from "vite-plus/test";
import { checkDesktopStorage } from "./desktopCompatibility";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("leaves web clients independent of desktop storage", async () => {
  vi.stubGlobal("window", { location: { protocol: "https:" } });
  await checkDesktopStorage();
});

it.each(["t3code:", "t3code-dev:"])("requires the bridge on %s origins", async (protocol) => {
  vi.stubGlobal("window", { location: { protocol } });
  await expect(checkDesktopStorage()).rejects.toThrow("desktop bridge");
});

it("accepts a new nightly with compatible storage without querying update state", async () => {
  const getUpdateState = vi.fn(async () => ({ currentVersion: "0.1.18-nightly.20261225.6774" }));
  vi.stubGlobal("window", { desktopBridge: { getUpdateState } });
  const databases = vi.fn(async () => [
    { name: "t3code:connection-runtime", version: 5 },
    { name: "other", version: 99 },
  ]);
  vi.stubGlobal("indexedDB", { databases });
  await checkDesktopStorage();
  expect(databases).toHaveBeenCalledTimes(1);
  expect(getUpdateState).not.toHaveBeenCalled();
});

it("accepts fresh profiles without an update API", async () => {
  vi.stubGlobal("window", { desktopBridge: {} });
  vi.stubGlobal("indexedDB", { databases: async () => [] });
  await checkDesktopStorage();
});

it("reports missing storage inspection support", async () => {
  vi.stubGlobal("window", { desktopBridge: {} });
  vi.stubGlobal("indexedDB", {});
  await expect(checkDesktopStorage()).rejects.toThrow("cannot inspect desktop storage");
});

it.each([4, 6])("rejects connection database version %i", async (version) => {
  vi.stubGlobal("window", { desktopBridge: {} });
  vi.stubGlobal("indexedDB", {
    databases: async () => [{ name: "t3code:connection-runtime", version }],
  });
  await expect(checkDesktopStorage()).rejects.toThrow(
    "expected t3code:connection-runtime version 5",
  );
});
