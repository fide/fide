import { expect, it, vi } from "vite-plus/test";

import {
  inviteToken,
  readLastWorkspaceId,
  resolveActiveWorkspace,
  writeLastWorkspaceId,
} from "./workspaceUrl";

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

it("restores the selected workspace on reload only while membership remains", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  try {
    writeLastWorkspaceId(beta.publicId);
    expect(resolveActiveWorkspace([alpha, beta], readLastWorkspaceId())).toBe(beta);
    expect(resolveActiveWorkspace([alpha], readLastWorkspaceId())).toBe(alpha);
    writeLastWorkspaceId(null);
    expect(readLastWorkspaceId()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
