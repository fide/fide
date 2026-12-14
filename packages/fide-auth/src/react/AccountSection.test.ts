import { expect, it, vi } from "vite-plus/test";

import {
  confirmPrimaryEmailChange,
  linkCallbackErrorMessage,
  nameToSave,
  requestPrimaryEmailChange,
  saveAccountName,
  sendCurrentEmailCode,
} from "./AccountSection";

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

it("runs the two-step email change flow (verify current email, then confirm new email)", async () => {
  const sendVerificationOtp = vi.fn(async () => ({ error: null }));
  const requestEmailChange = vi.fn(async () => ({ error: null }));
  const changeEmail = vi.fn(async () => ({ error: null }));
  const client = { emailOtp: { sendVerificationOtp, requestEmailChange, changeEmail } };

  expect(await sendCurrentEmailCode(client, "old@fide.test")).toBeNull();
  expect(sendVerificationOtp).toHaveBeenCalledWith({
    email: "old@fide.test",
    type: "email-verification",
  });

  expect(
    await requestPrimaryEmailChange(client, { newEmail: "new@fide.test", currentOtp: "111222" }),
  ).toBeNull();
  expect(requestEmailChange).toHaveBeenCalledWith({
    newEmail: "new@fide.test",
    otp: "111222",
  });

  expect(
    await confirmPrimaryEmailChange(client, { newEmail: "new@fide.test", newOtp: "333444" }),
  ).toBeNull();
  expect(changeEmail).toHaveBeenCalledWith({
    newEmail: "new@fide.test",
    otp: "333444",
  });
});

it("explains account_already_linked_to_different_user from link redirect errors", () => {
  expect(linkCallbackErrorMessage("")).toBeNull();
  expect(linkCallbackErrorMessage("?error=account_already_linked_to_different_user")).toMatch(
    /already linked to another Fide account/,
  );
  expect(linkCallbackErrorMessage("?error=unable_to_link_account")).toBe(
    "Could not link that account. Please try again.",
  );
});
