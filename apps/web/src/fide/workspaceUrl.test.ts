import { expect, it } from "vite-plus/test";

import { inviteToken, resolveActiveWorkspace } from "./workspaceUrl";

const alpha = { publicId: "workspace_alpha", slug: "alpha" };
const beta = { publicId: "workspace_beta", slug: "beta" };

it("resolves no memberships, multiple workspaces, switching and lost membership", () => {
  expect(resolveActiveWorkspace([], null)).toBeNull();
  expect(resolveActiveWorkspace([], alpha.publicId)).toBeNull();
  expect(resolveActiveWorkspace([alpha, beta], null)).toBe(alpha);
  expect(resolveActiveWorkspace([alpha, beta], beta.publicId)).toBe(beta);
  // Lost membership falls back to the first remaining workspace.
  expect(resolveActiveWorkspace([beta], alpha.publicId)).toBe(beta);
});

it("accepts only unambiguous invite links for the configured Fide service", () => {
  const origin = "https://fide.work";
  const token = "ab".repeat(32);
  const link = origin + "/?fideInvite=" + token;
  expect(inviteToken(link, origin)).toBe(token);
  expect(inviteToken(link, "https://dev.fide.work")).toBeNull();
  expect(inviteToken(link + "&fideInvite=" + token, origin)).toBeNull();
  expect(inviteToken(origin + "/?fideInvite=bad", origin)).toBeNull();
  expect(inviteToken("invalid", origin)).toBeNull();
});
