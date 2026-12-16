import { describe, expect, it } from "vite-plus/test";

import { describeClientAccess, labelConnectedClients } from "./gatewayClients.logic";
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
    expect(labels.get("g2")).toBe("Fide (Connection: Read-only) #1");
    expect(labels.get("g3")).toBe("Fide (Connection: Read-only) #2");
    expect(new Set(labels.values()).size).toBe(3);
  });
});

describe("describeClientAccess", () => {
  it("summarizes tool grants by app count", () => {
    expect(describeClientAccess({ kind: "tools", apps: 1 })).toBe("Selected tools in 1 app");
    expect(describeClientAccess({ kind: "tools", apps: 3 })).toBe("Selected tools in 3 apps");
  });
});
