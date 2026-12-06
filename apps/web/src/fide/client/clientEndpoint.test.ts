import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { clientApiEndpoint } from "./clientEndpoint";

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
