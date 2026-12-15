import { describe, expect, it } from "vite-plus/test";
import {
  inviteLink,
  inviteTokenFromLink,
  inviteTokenFromSearch,
  searchWithInvite,
  searchWithoutInvite,
} from "./inviteLink";

describe("inviteLink", () => {
  it("round-trips a token through the link's query string", () => {
    const url = new URL(inviteLink("https://app.example", "abc123"));
    expect(url.origin).toBe("https://app.example");
    expect(inviteTokenFromSearch(url.search)).toBe("abc123");
  });

  it("rejects an origin that is not an absolute URL", () => {
    expect(() => inviteLink("app.example", "abc123")).toThrow();
  });

  it("extracts a pasted invite link and rejects bare codes and non-web URLs", () => {
    expect(inviteTokenFromLink(inviteLink("https://app.example", "abc123"))).toBe("abc123");
    expect(inviteTokenFromLink("abc123")).toBeNull();
    expect(inviteTokenFromLink("https://app.example/")).toBeNull();
    expect(inviteTokenFromLink("ftp://app.example/?fideInvite=abc123")).toBeNull();
  });

  it("reads no token from other queries", () => {
    expect(inviteTokenFromSearch("")).toBeNull();
    expect(inviteTokenFromSearch("?fideInvite=")).toBeNull();
  });

  it("removes only the invite parameter", () => {
    expect(searchWithoutInvite("?fideInvite=abc&a=1")).toBe("?a=1");
    expect(searchWithoutInvite("?fideInvite=abc")).toBe("");
  });

  it("puts the invite back while keeping other query parameters", () => {
    expect(inviteTokenFromSearch(searchWithInvite("?a=1", "abc"))).toBe("abc");
    expect(searchWithInvite("?a=1", "abc")).toBe("?a=1&fideInvite=abc");
    expect(searchWithInvite("", "abc")).toBe("?fideInvite=abc");
  });
});
