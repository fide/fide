import { describe, expect, it, vi } from "vite-plus/test";

import {
  projectApprovalRequest,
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
        grant(
          { kind: "all" },
          {
            mode: "model",
            toolMode: "optimized",
            environment: { id: "env-a", label: "Laptop" },
          },
        ),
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

    it("rejects incomplete environment associations", async () => {
      const result = await createGatewayClient({
        fetch: async () =>
          clientsResponse(
            [grant({ kind: "all" }, { environment: { label: "Laptop" } })],
            "https://gateway-dev.fide.work",
          ),
      }).listConnectedClients("ws_1");
      expect(result.ok).toBe(false);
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

it("sends the environment identity with the requested desktop approval", async () => {
  const request = {
    workspace: "team",
    authorizationUrl: "authorization",
    environmentId: "env-a",
    environmentLabel: "Chris’s laptop",
  };
  for (const access of [{ connection: "engineering" }, { fullAccess: true }] as const) {
    const sent = projectApprovalRequest("https://fide.example", { ...request, access });
    expect(sent.url).toBe("https://fide.example/fide/gateway/t3/approve");
    expect(await sent.json()).toEqual({ ...request, ...access });
  }
});

describe("app inspection", () => {
  const signal = new AbortController().signal;
  it("pins skill references, tool schemas and source files to the requested version", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          version: "v1",
          skills: [{ name: "support", description: "Support guide" }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          name: "support",
          version: "v1",
          file: "refs/a b.md",
          files: ["SKILL.md", "refs/a b.md"],
          content: "Reference",
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ name: "issues.list", inputSchema: { type: "object" } }))
      .mockResolvedValueOnce(jsonResponse({ path: "src/a b.ts", size: 3, content: "abc" }));
    const client = createGatewayClient({ fetch });
    const prefix = "/fide/gateway/api/organizations/team/apps/help";
    const catalog = await client.appSection("team", "help", "skills", signal);
    expect(catalog).toMatchObject({
      ok: true,
      data: { version: "v1", skills: [{ name: "support" }] },
    });
    expect(
      await client.appSkill("team", "help", "support", "v1", "refs/a b.md", signal),
    ).toMatchObject({ ok: true, data: { content: "Reference" } });
    expect(await client.appTool("team", "help", "issues.list", "v1", signal)).toMatchObject({
      ok: true,
      data: { inputSchema: { type: "object" } },
    });
    expect(await client.appSourceFile("team", "help", "v1", "src/a b.ts", signal)).toMatchObject({
      ok: true,
      data: { content: "abc" },
    });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      prefix + "/skills",
      prefix + "/skills/support?version=v1&file=refs%2Fa+b.md",
      prefix + "/tools/issues.list?version=v1",
      prefix + "/versions/v1/display/file?path=src%2Fa+b.ts",
    ]);
    for (const [, init] of fetch.mock.calls) expect(init).toMatchObject({ method: "GET", signal });
  });
  it("shows denied access and malformed version data as errors", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ message: "Access denied" }, 403))
      .mockResolvedValueOnce(jsonResponse({ id: "v1", files: [] }));
    const client = createGatewayClient({ fetch });
    expect(await client.appSection("team", "help", "versions", signal)).toMatchObject({
      ok: false,
      error: { kind: "forbidden" },
    });
    expect(await client.appSource("team", "help", "v1", signal)).toMatchObject({
      ok: false,
      error: { kind: "drift" },
    });
  });
  it("keeps webhook callback URLs out of the view model", async () => {
    const client = createGatewayClient({
      fetch: async () =>
        jsonResponse([
          {
            id: "w",
            name: "push",
            status: "active",
            createdAt: "2026-12-17T00:00:00Z",
            callbackUrl: "omitted",
          },
        ]),
    });
    const result = await client.appSection("team", "help", "webhooks", signal);
    expect(result).toEqual({
      ok: true,
      data: [{ id: "w", name: "push", status: "active", createdAt: "2026-12-17T00:00:00Z" }],
    });
  });
});

describe("app tool runs", () => {
  it("keeps the catalog's router names, account bindings and destructive hints", async () => {
    const index = {
      version: "v1",
      accounts: { app: { shared: ["a1"] }, user: { personal: ["a2"] } },
      routers: [{ path: "issues", title: "Issues" }],
      items: [
        {
          app: "help",
          version: "v1",
          name: "issues.delete",
          description: "Delete an issue",
          annotations: { destructiveHint: true },
        },
      ],
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(jsonResponse(index));
    const client = createGatewayClient({ fetch });
    expect(await client.listAppTools("team", "help", { version: "v1" })).toMatchObject({
      ok: true,
      data: index,
    });
    expect(fetch.mock.calls[0]?.[0]).toBe(
      "/fide/gateway/api/organizations/team/apps/help/tools/index?version=v1",
    );
  });
  it("uses the selected version and only answers the approval on an explicit request", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ status: "approval-required", requestId: "apr_1" }))
      .mockResolvedValueOnce(
        jsonResponse({
          status: "pending",
          request: {
            status: "approval-required",
            requestId: "apr_1",
            expiresAt: 2000000000000,
            invocation: { tool: "issues.create", input: { title: "Test" } },
            elicitation: {
              mode: "form",
              message: "Approve?",
              requestedSchema: { type: "object", properties: {} },
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          status: "answered",
          result: { status: "completed", value: { id: 42 } },
          reference: "call_1",
        }),
      );
    const client = createGatewayClient({ fetch });
    const body = {
      tool: "issues.create",
      version: "v1",
      kind: "mutation" as const,
      input: { title: "Test" },
    };
    const prefix = "/fide/gateway/api/organizations/team/apps/help/tools";
    const signal = new AbortController().signal;
    expect(await client.runTool("team", "help", body)).toMatchObject({
      ok: true,
      data: { status: "approval-required", requestId: "apr_1" },
    });
    expect(await client.toolApproval("team", "help", "apr_1", signal)).toMatchObject({
      ok: true,
      data: { status: "pending", request: { invocation: { input: body.input } } },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const response = { action: "accept" as const, content: {} };
    expect(await client.answerToolApproval("team", "help", "apr_1", response)).toMatchObject({
      ok: true,
      data: { result: { status: "completed", value: { id: 42 } }, reference: "call_1" },
    });
    expect(fetch.mock.calls).toMatchObject([
      [prefix + "/run", { method: "POST", body: JSON.stringify(body) }],
      [prefix + "/approvals/apr_1", { method: "GET", signal }],
      [prefix + "/approvals/apr_1", { method: "POST", body: JSON.stringify({ response }) }],
    ]);
  });
  it("does not retry an unconfirmed run", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("offline"));
    const client = createGatewayClient({ fetch });
    expect(
      await client.runTool("team", "help", {
        tool: "issues.create",
        version: "v1",
        kind: "mutation",
        input: {},
      }),
    ).toMatchObject({ ok: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("account metadata", () => {
  it("saves the name and agent description and can clear just the description", async () => {
    const changes = { label: "Support", description: "Use for inbound customer issues." };
    const account = {
      id: "acc_1",
      provider: "linear",
      method: "oauth",
      owner: "user_1",
      createdAt: "2026-12-20",
      ...changes,
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse(account))
      .mockResolvedValueOnce(jsonResponse({ ...account, description: null }));
    const client = createGatewayClient({ fetch });
    expect(await client.updateAccount("team", "acc_1", changes)).toMatchObject({
      ok: true,
      data: changes,
    });
    expect(await client.updateAccount("team", "acc_1", { description: null })).toMatchObject({
      ok: true,
      data: { label: "Support", description: null },
    });
    const path = "/fide/gateway/api/organizations/team/accounts/acc_1";
    expect(fetch.mock.calls).toMatchObject([
      [path, { method: "PATCH", body: JSON.stringify(changes) }],
      [path, { method: "PATCH", body: JSON.stringify({ description: null }) }],
    ]);
  });

  it("returns the gateway's refusal if account access changed", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(jsonResponse({}, 403));
    const client = createGatewayClient({ fetch });
    expect(await client.updateAccount("team", "acc_1", { label: "Work" })).toMatchObject({
      ok: false,
      error: { status: 403 },
    });
  });
});

describe("app management", () => {
  it("commits a complete source tree against the revision read without deploying", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ revision: { commit: "next" } }),
    );
    const client = createGatewayClient({ fetch: fetchMock });
    const files = [
      { path: "index.ts", content: "export {}" },
      { path: "assets/logo.png", object: "blob", size: 30 },
      { path: "icon.png", content: "AQ==", encoding: "base64" as const },
    ];
    expect(await client.commitSource("org", "app", "base", files, "Update")).toEqual({
      ok: true,
      data: { revision: { commit: "next" } },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      gatewayOrgPath("org", "/apps/app/commits"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ expected: "base", files, message: "Update" }),
      }),
    );
  });
  it("keeps schedule changes scoped to the selected copy and reports denied requests", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ message: "Denied" }, 403));
    const client = createGatewayClient({ fetch: fetchMock });
    const result = await client.scheduleAction("org", "app", "weekly", {
      id: "mine",
      enabled: false,
      approvalMode: "browser",
    });
    expect(result).toMatchObject({ ok: false, error: { kind: "forbidden" } });
    expect(fetchMock).toHaveBeenCalledWith(
      gatewayOrgPath("org", "/apps/app/schedules/weekly/copies/mine"),
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ enabled: false, approvalMode: "browser" }),
      }),
    );
  });
  it("reconnects the selected account without creating a new account on failure", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({}, 403));
    const result = await createGatewayClient({ fetch: fetchMock }).startAppAccountConnection(
      "org",
      "app",
      "user",
      "github",
      { account: "acc_2" },
    );
    expect(result.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      gatewayOrgPath("org", "/apps/app/accounts/user/github/connections"),
      expect.objectContaining({ method: "POST", body: JSON.stringify({ account: "acc_2" }) }),
    );
  });
});

it("loads run actions from details and uses the correct cursor for each activity feed", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      jsonResponse({
        runs: [{ run: "r1", name: "Sync", startedAt: "2026-12-20", status: "running" }],
        next: "cursor+1",
      }),
    )
    .mockResolvedValueOnce(jsonResponse({ run: "r1", actions: ["cancel"], steps: [] }))
    .mockResolvedValueOnce(jsonResponse({ items: [] }));
  const client = createGatewayClient({ fetch: fetchMock });
  const signal = new AbortController().signal;
  const page = await client.appSection("org", "app", "runs", signal, "cursor+0");
  expect(page).toMatchObject({ ok: true, data: { runs: [{ run: "r1" }], next: "cursor+1" } });
  expect(await client.recordDetails("org", "app", "runs", "r1", signal)).toMatchObject({
    ok: true,
    data: { actions: ["cancel"] },
  });
  await client.appSection("org", "app", "workflow-runs", signal, "last");
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(
    ["runs?before=cursor%2B0", "runs/r1", "workflow-runs?cursor=last"].map((path) =>
      gatewayOrgPath("org", "/apps/app/" + path),
    ),
  );
});
