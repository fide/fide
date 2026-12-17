import { expect, it } from "vite-plus/test";
import { desktopGatewayRequest } from "./gatewayClient";

it("sends the Better Auth plugin session only to the desktop cloud proxy", () => {
  const auth = new Proxy(
    {},
    {
      get: (_, key) => (key === "getCookie" ? () => "session_token=test" : undefined),
    },
  );
  const origin = "https://app.example";
  const path = "/fide/gateway/api/organizations/ws/inventory";
  const request = desktopGatewayRequest(origin, auth, path);
  expect(request.url).toBe(origin + path);
  expect(request.headers.get("better-auth-cookie")).toBe("session_token=test");
  expect(request.credentials).toBe("omit");
  expect(request.redirect).toBe("error");
  expect(() => desktopGatewayRequest(origin, auth, "https://elsewhere.example" + path)).toThrow();
  expect(() => desktopGatewayRequest(origin, auth, "/fide/api/auth")).toThrow();
});
