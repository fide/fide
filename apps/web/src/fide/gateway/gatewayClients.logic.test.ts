import { describe, expect, it } from "vite-plus/test";

import { describeClientAccess, labelConnectedClients, signInsFor } from "./gatewayClients.logic";
import type { GatewayConnectedClient } from "./gatewaySchemas";

function grant(
  id: string,
  name: string | null,
  access: GatewayConnectedClient["access"],
  connectedAt = "2026-12-01T00:00:00.000Z",
): GatewayConnectedClient {
  return { id, name, icon: null, connectedAt, lastActiveAt: null, access };
}

describe("labelConnectedClients", () => {
  it("keeps unique names and names unnamed clients", () => {
    const labels = labelConnectedClients([
      grant("g1", "Claude Desktop", { kind: "all" }),
      grant("g2", "  ", { kind: "all" }),
    ]);
    expect(labels.get("g1")).toBe("Claude Desktop");
    expect(labels.get("g2")).toBe("Unnamed MCP client");
  });

  it("uses current environment names, retaining recorded labels only for unknown IDs", () => {
    const base = grant("old", "T3 Code", { kind: "all" });
    const clients = [
      base,
      { ...base, id: "a", environment: { id: "one", label: "Previous" } },
      { ...base, id: "b", environment: { id: "two", label: "Remote" } },
    ];
    const labels = labelConnectedClients(clients, new Map([["one", "Laptop"]]));
    expect(labels.get("old")).toBe("T3 Code");
    expect(labels.get("a")).toBe("T3 Code · Laptop");
    expect(labels.get("b")).toBe("T3 Code · Remote");
    const renamed = labelConnectedClients(clients, new Map([["one", "Remote"]]));
    expect(renamed.get("a")).toBe("T3 Code · Remote #1");
    expect(renamed.get("b")).toBe("T3 Code · Remote #2");
  });

  it("tells repeated names apart by access, then by connection order", () => {
    const labels = labelConnectedClients([
      grant(
        "g3",
        "Fide",
        { kind: "connection", connection: "mc_1", name: "Read-only" },
        "2026-12-03T00:00:00.000Z",
      ),
      grant("g1", "Fide", { kind: "all" }),
      grant(
        "g2",
        "Fide",
        { kind: "connection", connection: "mc_1", name: "Read-only" },
        "2026-12-02T00:00:00.000Z",
      ),
    ]);
    expect(labels.get("g1")).toBe("Fide (Full access)");
    expect(labels.get("g2")).toBe("Fide (Read-only) #1");
    expect(labels.get("g3")).toBe("Fide (Read-only) #2");
    expect(new Set(labels.values()).size).toBe(3);
  });
});

describe("describeClientAccess", () => {
  it("summarizes tool grants by app count", () => {
    expect(describeClientAccess({ kind: "tools", apps: 1 })).toBe("Selected tools in 1 app");
    expect(describeClientAccess({ kind: "tools", apps: 3 })).toBe("Selected tools in 3 apps");
  });
});

it("keeps full access, named connections and unmatched sign-ins separate", () => {
  const clients = [
    grant("one", "T3", { kind: "connection", connection: "a", name: "Full access" }),
    grant("two", "T3", { kind: "all" }),
    grant("three", "T3", { kind: "connection", connection: "missing", name: "Full access" }),
    grant("four", "Fide", { kind: "desktop" }),
    grant("five", "CLI", { kind: "api" }),
    grant("six", "Claude", { kind: "tools", apps: 2 }),
  ];
  expect(signInsFor(clients, { kind: "connection", id: "a" })).toEqual(clients.slice(0, 1));
  expect(signInsFor(clients, { kind: "full" })).toEqual(clients.slice(1, 2));
  expect(signInsFor(clients, { kind: "other", ids: new Set(["a"]) })).toEqual(clients.slice(2));
});
