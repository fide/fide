import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  a2aAgentCardUrl,
  a2aEndpointUrl,
  clientApiEndpoint,
  mcpEndpointUrl,
} from "./clientEndpoint";

const projectId = ProjectId.make("project-1");

describe("clientApiEndpoint", () => {
  it("builds a direct public URL for a public host", () => {
    expect(
      clientApiEndpoint(
        { targetTag: "PrimaryConnectionTarget", httpBaseUrl: "https://env.fide.work" },
        projectId,
      ),
    ).toEqual({
      kind: "direct",
      url: "https://env.fide.work/api/client/project-1",
      reach: "public",
    });
  });

  it("classifies loopback and private network hosts", () => {
    expect(
      clientApiEndpoint(
        { targetTag: "PrimaryConnectionTarget", httpBaseUrl: "http://127.0.0.1:3773" },
        projectId,
      ),
    ).toEqual({
      kind: "direct",
      url: "http://127.0.0.1:3773/api/client/project-1",
      reach: "loopback",
    });
    expect(
      clientApiEndpoint(
        { targetTag: "BearerConnectionTarget", httpBaseUrl: "http://192.168.1.20:3773" },
        projectId,
      ),
    ).toEqual({
      kind: "direct",
      url: "http://192.168.1.20:3773/api/client/project-1",
      reach: "network",
    });
  });

  it("returns an indirect path for relay or SSH connections", () => {
    expect(
      clientApiEndpoint(
        { targetTag: "RelayConnectionTarget", httpBaseUrl: "https://relay.fide.work" },
        projectId,
      ),
    ).toEqual({
      kind: "indirect",
      path: "/api/client/project-1",
    });
  });
});

describe("a2aEndpointUrl", () => {
  it("builds a direct A2A JSON-RPC URL for direct connections", () => {
    expect(
      a2aEndpointUrl(
        { targetTag: "PrimaryConnectionTarget", httpBaseUrl: "https://env.fide.work/app" },
        projectId,
      ),
    ).toBe("https://env.fide.work/a2a/project-1");
    expect(
      a2aEndpointUrl(
        { targetTag: "BearerConnectionTarget", httpBaseUrl: "http://127.0.0.1:3773" },
        ProjectId.make("project/with space"),
      ),
    ).toBe("http://127.0.0.1:3773/a2a/project%2Fwith%20space");
  });

  it("returns null for non-direct relay or SSH connections", () => {
    expect(
      a2aEndpointUrl(
        { targetTag: "RelayConnectionTarget", httpBaseUrl: "https://relay.fide.work" },
        projectId,
      ),
    ).toBeNull();
    expect(
      a2aEndpointUrl(
        { targetTag: "SshConnectionTarget", httpBaseUrl: "http://127.0.0.1:41234" },
        projectId,
      ),
    ).toBeNull();
  });
});

describe("a2aAgentCardUrl", () => {
  it("builds a direct Agent Card URL for direct connections", () => {
    expect(
      a2aAgentCardUrl(
        { targetTag: "PrimaryConnectionTarget", httpBaseUrl: "https://env.fide.work/app" },
        projectId,
      ),
    ).toBe("https://env.fide.work/a2a/project-1/.well-known/agent-card.json");
    expect(
      a2aAgentCardUrl(
        { targetTag: "BearerConnectionTarget", httpBaseUrl: "http://192.168.1.20:3773" },
        ProjectId.make("project/with space"),
      ),
    ).toBe("http://192.168.1.20:3773/a2a/project%2Fwith%20space/.well-known/agent-card.json");
  });

  it("returns null for non-direct relay or SSH connections", () => {
    expect(
      a2aAgentCardUrl(
        { targetTag: "RelayConnectionTarget", httpBaseUrl: "https://relay.fide.work" },
        projectId,
      ),
    ).toBeNull();
    expect(
      a2aAgentCardUrl(
        { targetTag: "SshConnectionTarget", httpBaseUrl: "http://127.0.0.1:41234" },
        projectId,
      ),
    ).toBeNull();
  });
});

describe("mcpEndpointUrl", () => {
  it("builds the MCP URL for direct connections only", () => {
    expect(
      mcpEndpointUrl({
        targetTag: "PrimaryConnectionTarget",
        httpBaseUrl: "https://env.fide.work",
      }),
    ).toBe("https://env.fide.work/mcp");
    expect(
      mcpEndpointUrl({
        targetTag: "RelayConnectionTarget",
        httpBaseUrl: "https://relay.fide.work",
      }),
    ).toBeNull();
  });
});
