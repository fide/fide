import { ConvexError } from "convex/values";
import { expect, it, vi } from "vite-plus/test";

import { acceptInvite } from "./acceptInvite";

const workspace = { publicId: "ws_1", slug: "team" };

it("returns the joined workspace", async () => {
  const accept = vi.fn(async () => workspace);
  expect(await acceptInvite("token", accept)).toEqual({ ok: true, workspace });
  expect(accept).toHaveBeenCalledWith({ token: "token" });
});

it("reports the backend's message for a rejected invite", async () => {
  const accept = vi.fn(async () => {
    throw new ConvexError("This invite link is invalid or has been revoked.");
  });
  expect(await acceptInvite("token", accept)).toEqual({
    ok: false,
    message: "This invite link is invalid or has been revoked.",
  });
});

it("reports a connection hint for other failures", async () => {
  const accept = vi.fn(async () => {
    throw new Error("socket closed");
  });
  expect(await acceptInvite("token", accept)).toEqual({
    ok: false,
    message: "Check your connection and open the link again.",
  });
});
