import { expect, it, vi } from "vite-plus/test";
import { approvalUrl, confirmationCode } from "./approval";
import { createDesktopAuth } from "./desktopAuth";

const origin = "https://fide.example";

it("sends only the public request identifier to browser approval", () => {
  const id = "0123abcd".repeat(8);
  expect(approvalUrl(origin, id)).toBe(origin + "/connect/device?frontend=" + id);
  expect(confirmationCode(id)).toBe("0123-ABCD");
  expect(confirmationCode("a".repeat(48))).toBeNull();
  expect(() => approvalUrl(origin, "invalid")).toThrow();
  expect(() => approvalUrl("http://fide.example", id)).toThrow();
});

it("isolates a desktop grant by client and clears it on sign-out", async () => {
  const storage = { getItem: vi.fn(), setItem: vi.fn() };
  const cookies: (string | null)[] = [];
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(String(url)).toMatch(/^https:\/\/fide\.example\/fide\/api\/auth\/t3\//);
    expect(init.credentials).toBe("omit");
    cookies.push(new Headers(init.headers).get("better-auth-cookie"));
    return Response.json(
      {},
      {
        headers: String(url).endsWith("/frontend/poll")
          ? { "set-better-auth-cookie": "fide.session_token=example; Path=/; Secure" }
          : {},
      },
    );
  });
  try {
    const client = createDesktopAuth(origin);
    await client.$fetch("/frontend/poll", { method: "POST", body: {} });
    await client.$fetch("/get-session");
    await createDesktopAuth(origin).$fetch("/get-session");
    await client.signOut();
    await client.$fetch("/get-session");
    expect(cookies).toEqual([
      "",
      "fide.session_token=example",
      "",
      "fide.session_token=example",
      "",
    ]);
    expect(storage.setItem).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
