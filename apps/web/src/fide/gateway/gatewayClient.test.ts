import { describe, expect, it, vi } from "vite-plus/test";

import {
  desktopGatewayRequest,
  createGatewayClient,
  gatewayOrgPath,
  parseGatewayOriginHeader,
} from "./gatewayClient";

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

  describe("connected clients", () => {
    const grant = (access: unknown, extra: Record<string, unknown> = {}) => ({
      id: "grant_1",
      name: "Fide",
      icon: null,
      connectedAt: "2026-12-01T00:00:00.000Z",
      lastActiveAt: null,
      access,
      ...extra,
    });

    function clientsResponse(body: unknown, origin: string | null): Response {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (origin !== null) headers["X-Fide-Gateway-Origin"] = origin;
      return new Response(JSON.stringify(body), { status: 200, headers });
    }

    it("decodes every access variant and the proxy's gateway origin", async () => {
      const body = [
        grant({ kind: "all" }, { mode: "model", toolMode: "optimized" }),
        grant({ kind: "tools", apps: 2 }),
        grant({ kind: "connection", connection: "mc_1", name: "Read-only GitHub" }),
        grant({ kind: "api" }),
        grant({ kind: "desktop" }, { lastActiveAt: "2026-12-02T00:00:00.000Z" }),
      ];
      const fetchMock = vi.fn<typeof fetch>(async () =>
        clientsResponse(body, "https://gateway-dev.fide.work"),
      );
      const result = await createGatewayClient({ fetch: fetchMock }).listConnectedClients("ws_1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/fide/gateway/api/organizations/ws_1/mcp-agents",
        expect.objectContaining({ method: "GET" }),
      );
      expect(result).toEqual({
        ok: true,
        data: { clients: body, gatewayOrigin: "https://gateway-dev.fide.work" },
      });
    });

    it("fails loudly when the origin header is missing or invalid", async () => {
      for (const origin of [null, "https://gateway.fide.work/mcp", "http://gateway.fide.work"]) {
        const fetchMock = vi.fn<typeof fetch>(async () => clientsResponse([], origin));
        const result = await createGatewayClient({ fetch: fetchMock }).listConnectedClients("ws_1");
        expect(result.ok ? null : result.error.kind).toBe("drift");
      }
    });

    it("fails loudly on a malformed grant", async () => {
      const fetchMock = vi.fn<typeof fetch>(async () =>
        clientsResponse([grant({ kind: "everything" })], "https://gateway.fide.work"),
      );
      const result = await createGatewayClient({ fetch: fetchMock }).listConnectedClients("ws_1");
      expect(result.ok ? null : result.error.kind).toBe("drift");
    });

    it("revokes one client grant by encoded ID", async () => {
      const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
      const result = await createGatewayClient({ fetch: fetchMock }).revokeConnectedClient(
        "ws_1",
        "grant/1",
      );
      expect(result).toEqual({ ok: true, data: undefined });
      expect(fetchMock).toHaveBeenCalledWith(
        "/fide/gateway/api/organizations/ws_1/mcp-agents/grant%2F1/revoke",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  it("accepts only bare https or loopback http gateway origins", () => {
    expect(parseGatewayOriginHeader("https://gateway.fide.work")).toBe("https://gateway.fide.work");
    expect(parseGatewayOriginHeader("http://localhost:8787")).toBe("http://localhost:8787");
    expect(parseGatewayOriginHeader("https://user:pw@gateway.fide.work")).toBeNull();
    expect(parseGatewayOriginHeader("https://gateway.fide.work/")).toBeNull();
    expect(parseGatewayOriginHeader("javascript:alert(1)")).toBeNull();
  });

  describe("groups", () => {
    const group = { id: "grp_1", revision: "rev_1", name: "Core", description: "", memberIds: [] };

    it("reports drift when a group member lacks its user id", async () => {
      const fetchMock = vi.fn<typeof fetch>(async () =>
        jsonResponse({
          groups: [group],
          members: [{ id: "mem_1", name: "A", email: "a@example.com", image: null }],
          canManage: true,
        }),
      );
      const result = await createGatewayClient({ fetch: fetchMock }).listGroups("ws_1");

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("drift");
    });
  });
});

it("sends credentialed desktop requests only to the hosted gateway proxy", () => {
  const origin = "https://fide.example";
  const path = gatewayOrgPath("ws_1", "/inventory");
  const request = desktopGatewayRequest(origin, path);
  expect(request.url).toBe(origin + path);
  expect(request.credentials).toBe("include");
  expect(request.redirect).toBe("error");
  expect(request.headers.get("X-Fide-Client")).toBe("t3-desktop");
  expect(request.headers.has("Better-Auth-Cookie")).toBe(false);
  expect(() => desktopGatewayRequest(origin, "//other.example" + path)).toThrow();
  expect(() => desktopGatewayRequest(origin, "/fide/gateway/../private")).toThrow();
});

it("starts browser consent for the selected workspace and propagates access loss", async () => {
  const requests: Request[] = [];
  const client = createGatewayClient({
    fetch: async (input, init) => {
      const request = desktopGatewayRequest("https://fide.example", String(input), init);
      requests.push(request);
      if (requests.length === 2) return jsonResponse({ message: "Membership removed" }, 403);
      return jsonResponse({
        status: "redirect",
        authorizationUrl: "https://provider.example/consent",
        expiresAt: "2026-12-18T10:00:00Z",
        redirectUri: "https://gateway.example/api/oauth/callback",
      });
    },
  });
  const start = (workspace: string) =>
    client.startAccountConnectionOAuth(workspace, "connection", { method: "oauth2" });
  expect(await start("first")).toMatchObject({ ok: true, data: { status: "redirect" } });
  expect(await start("second")).toMatchObject({
    ok: false,
    error: { kind: "forbidden", message: "Membership removed" },
  });
  expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
    "/fide/gateway/api/organizations/first/connections/connection/oauth/start",
    "/fide/gateway/api/organizations/second/connections/connection/oauth/start",
  ]);
  for (const request of requests) {
    expect(request.headers.has("X-Fide-Desktop-Key")).toBe(false);
    expect(await request.json()).toEqual({ method: "oauth2" });
  }
});
