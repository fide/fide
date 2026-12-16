import { describe, expect, it, vi } from "vite-plus/test";

import { createGatewayClient, gatewayOrgPath } from "./gatewayClient";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("gatewayClient", () => {
  it("builds relative organization paths without baking in an origin", () => {
    expect(gatewayOrgPath("ws/alpha beta", "/resources")).toBe(
      "/fide/gateway/api/organizations/ws%2Falpha%20beta/resources",
    );
  });

  it("decodes resources including a groups audience cleanly", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        pendingApp: false,
        apps: [
          {
            app: {
              id: "app_1",
              slug: "github",
              code: "code_1",
              repository: null,
              owner: "organization:ws_1",
              name: "GitHub",
              activeVersion: "ver_1",
              copiedFrom: null,
              requirements: { accounts: {} },
              createdAt: "2026-01-01T00:00:00.000Z",
            },
            access: {
              app: "app_1",
              creator: "user_1",
              audience: { kind: "groups", groups: ["grp_1", "grp_2"] },
              revision: "rev_1",
              canManage: true,
              canUse: true,
            },
            linkedAccounts: [],
            appLinks: [],
          },
        ],
        accounts: [],
      }),
    );

    const client = createGatewayClient({ fetch: fetchMock });
    const result = await client.listResources("ws_1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/fide/gateway/api/organizations/ws_1/resources",
      expect.objectContaining({
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.apps[0]?.access.audience).toEqual({
        kind: "groups",
        groups: ["grp_1", "grp_2"],
      });
    }
  });

  it("fails loudly with a drift error when upstream payload shape does not match the schema", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        pendingApp: false,
        apps: [
          {
            app: {
              id: "app_1",
              slug: "github",
              code: "code_1",
              repository: null,
              owner: "organization:ws_1",
              name: "GitHub",
              activeVersion: "ver_1",
              copiedFrom: null,
              requirements: { accounts: {} },
              createdAt: "2026-01-01T00:00:00.000Z",
            },
            // Drifted audience kind & missing canManage/canUse flags
            access: {
              app: "app_1",
              creator: null,
              audience: { kind: "team_legacy" },
              revision: "rev_1",
            },
            linkedAccounts: [],
            appLinks: [],
          },
        ],
        accounts: [],
      }),
    );

    const client = createGatewayClient({ fetch: fetchMock });
    const result = await client.listResources("ws_1");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("drift");
      if (result.error.kind === "drift") {
        expect(result.error.path).toBe("/fide/gateway/api/organizations/ws_1/resources");
        expect(result.error.message).toContain("did not match the expected contract");
      }
    }
  });

  it("maps 401 responses to unauthenticated", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ _tag: "Unauthorized", message: "Sign in required." }, 401),
    );
    const client = createGatewayClient({ fetch: fetchMock });
    const result = await client.listResources("ws_1");

    expect(result).toEqual({
      ok: false,
      error: {
        kind: "unauthenticated",
        status: 401,
        message: "Sign in required.",
      },
    });
  });

  it("maps 403 responses to forbidden", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          _tag: "OrganizationForbidden",
          message: "Your current membership or role does not allow this action.",
        },
        403,
      ),
    );
    const client = createGatewayClient({ fetch: fetchMock });
    const result = await client.updateAppAccess("ws_1", "app_1", {
      audience: { kind: "everyone" },
      revision: "rev_1",
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: "forbidden",
        status: 403,
        tag: "OrganizationForbidden",
        message: "Your current membership or role does not allow this action.",
      },
    });
  });

  it("maps 5xx, network errors, and local HTML fallbacks to unavailable without throwing", async () => {
    const serverErrorClient = createGatewayClient({
      fetch: vi.fn<typeof fetch>(async () => jsonResponse({ message: "Upstream down" }, 503)),
    });
    const serverError = await serverErrorClient.listMcpConnections("ws_1");
    expect(serverError).toEqual({
      ok: false,
      error: {
        kind: "unavailable",
        status: 503,
        message: "Upstream down",
      },
    });

    const networkError = new TypeError("Failed to fetch");
    const offlineClient = createGatewayClient({
      fetch: vi.fn<typeof fetch>(async () => {
        throw networkError;
      }),
    });
    const offlineResult = await offlineClient.listMcpConnections("ws_1");
    expect(offlineResult.ok).toBe(false);
    if (!offlineResult.ok) {
      expect(offlineResult.error.kind).toBe("unavailable");
      if (offlineResult.error.kind === "unavailable") {
        expect(offlineResult.error.cause).toBe(networkError);
      }
    }

    const htmlFallbackClient = createGatewayClient({
      fetch: vi.fn<typeof fetch>(
        async () =>
          new Response("<!doctype html><html><body>SPA</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      ),
    });
    const htmlResult = await htmlFallbackClient.listResources("ws_1");
    expect(htmlResult.ok).toBe(false);
    if (!htmlResult.ok) {
      expect(htmlResult.error.kind).toBe("unavailable");
    }
  });

  it("maps 4xx gateway errors to api_error with parsed tag and message", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse(
        {
          _tag: "AccessConflict",
          reason: "changed",
          message: "Sharing changed since it was read.",
        },
        409,
      ),
    );
    const client = createGatewayClient({ fetch: fetchMock });
    const result = await client.updateAppAccess("ws_1", "app_1", {
      audience: { kind: "everyone" },
      revision: "rev_1",
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: "api_error",
        status: 409,
        tag: "AccessConflict",
        reason: "changed",
        message: "Sharing changed since it was read.",
      },
    });
  });
});
