import { expect, it, vi } from "vite-plus/test";

import { nameToSave, saveAccountName } from "./AccountSection";

it("saves only a changed, non-empty name, trimmed", () => {
  expect(nameToSave("  Ada  ", "Grace")).toBe("Ada");
  expect(nameToSave("Ada ", "Ada")).toBeNull();
  expect(nameToSave("   ", "Ada")).toBeNull();
});

it("returns no error when the save succeeds", async () => {
  const updateUser = vi.fn(async () => ({ error: null }));
  expect(await saveAccountName(updateUser, "Ada")).toBeNull();
  expect(updateUser).toHaveBeenCalledWith({ name: "Ada" });
});

it("returns the server's message, or a fallback, when the save is rejected", async () => {
  expect(await saveAccountName(async () => ({ error: { message: "Too long" } }), "Ada")).toBe(
    "Too long",
  );
  expect(await saveAccountName(async () => ({ error: {} }), "Ada")).toBe(
    "Could not save your name. Please try again.",
  );
});

it("returns the fallback when the request throws", async () => {
  const updateUser = async () => {
    throw new Error("offline");
  };
  expect(await saveAccountName(updateUser, "Ada")).toBe(
    "Could not save your name. Please try again.",
  );
});
