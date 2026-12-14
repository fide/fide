import { ConvexError } from "convex/values";
import { expect, it, vi } from "vite-plus/test";

import type { FideAcceptInviteResult } from "../api";
import { acceptInvite } from "./acceptInvite";

const workspace = { publicId: "ws_1", slug: "team" };

it("returns the joined workspace", async () => {
  const accept = vi.fn(
    async (): Promise<FideAcceptInviteResult> => ({ status: "accepted", ...workspace }),
  );
  expect(await acceptInvite("token", accept)).toEqual({ ok: true, workspace });
  expect(accept).toHaveBeenCalledWith({ token: "token" });
});

it("reports when mailbox verification is required for a different email", async () => {
  const accept = vi.fn(
    async (): Promise<FideAcceptInviteResult> => ({
      status: "verification_required",
      workspaceName: "Acme",
      invitedEmail: "chris@acme.test",
    }),
  );
  expect(await acceptInvite("token", accept)).toEqual({
    ok: false,
    kind: "verification_required",
    workspaceName: "Acme",
    invitedEmail: "chris@acme.test",
  });
});

it("forwards a verification code and reports invalid codes", async () => {
  const accept = vi.fn(
    async (): Promise<FideAcceptInviteResult> => ({
      status: "invalid_code",
      message: "That verification code is incorrect. Try again.",
    }),
  );
  expect(await acceptInvite("token", accept, "123456")).toEqual({
    ok: false,
    kind: "invalid_code",
    message: "That verification code is incorrect. Try again.",
  });
  expect(accept).toHaveBeenCalledWith({ token: "token", verificationCode: "123456" });
});

it("reports the backend's message for a rejected invite", async () => {
  const accept = vi.fn(async (): Promise<FideAcceptInviteResult> => {
    throw new ConvexError("This invitation is invalid, expired, or has already been used.");
  });
  expect(await acceptInvite("token", accept)).toEqual({
    ok: false,
    kind: "error",
    message: "This invitation is invalid, expired, or has already been used.",
  });
});

it("reports a connection hint for other failures", async () => {
  const accept = vi.fn(async (): Promise<FideAcceptInviteResult> => {
    throw new Error("socket closed");
  });
  expect(await acceptInvite("token", accept)).toEqual({
    ok: false,
    kind: "error",
    message: "Check your connection and open the link again.",
  });
});
