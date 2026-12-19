import { expect, it } from "vite-plus/test";
import { accountPageScope } from "./accountPage";

it.each(["t3-profile", "t3-security", "t3-connect", "t3-chat", "mobile-clients"] as const)(
  "keeps %s independent of the Fide session",
  (page) => {
    const original = accountPageScope(page, "session", "alpha", "user");
    expect(original.fide).toBe(false);
    expect(accountPageScope(page, null, undefined, "user")).toEqual(original);
    expect(accountPageScope(page, null, undefined, "another").key).not.toBe(original.key);
  },
);

it("clears workspace edits on switch without resetting the Fide profile", () => {
  for (const page of ["members", "details", "tools"] as const) {
    const original = accountPageScope(page, "session", "alpha", "user");
    expect(original.fide).toBe(true);
    expect(accountPageScope(page, "session", "alpha", null)).toEqual(original);
    expect(accountPageScope(page, "session", "beta", "user").key).not.toBe(original.key);
  }
  expect(accountPageScope("account", "session", "alpha", "user")).toEqual(
    accountPageScope("account", "session", "beta", null),
  );
});
