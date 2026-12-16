import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as McpOAuth from "../../auth/McpOAuth.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { approvalFields } from "./approvalFields.ts";

const alpha = ProjectId.make("project-alpha");
const beta = ProjectId.make("project-beta");

const layerProjects = Layer.succeed(ProjectStore.ProjectStoreV2, {
  listShells: () =>
    Effect.succeed([
      { id: alpha, title: "Alpha" },
      { id: beta, title: "Beta" },
    ]),
} as unknown as ProjectStore.ProjectStoreV2["Service"]);

const authorization = (
  audience: McpOAuth.AuthorizationRequest["audience"],
  peerLink = false,
): McpOAuth.AuthorizationRequest => ({
  client: { clientId: "client", name: "Agent", redirectUris: [], peerLink },
  redirectUri: "http://127.0.0.1/callback",
  codeChallenge: "challenge",
  state: undefined,
  resource: "http://127.0.0.1/mcp",
  audience,
  issuer: "http://127.0.0.1",
});

it.layer(layerProjects)("approvalFields", (it) => {
  it.effect("offers every project to an MCP client", () =>
    Effect.gen(function* () {
      const fields = yield* approvalFields(authorization({ kind: "mcp" }));
      assert.deepStrictEqual(fields, {
        availableProjects: [
          { id: alpha, title: "Alpha" },
          { id: beta, title: "Beta" },
        ],
      });
    }),
  );

  it.effect("offers no project choice to a peer link", () =>
    Effect.gen(function* () {
      const fields = yield* approvalFields(authorization({ kind: "mcp" }, true));
      assert.deepStrictEqual(fields, {});
    }),
  );

  it.effect("locks an A2A grant to its project", () =>
    Effect.gen(function* () {
      const fields = yield* approvalFields(authorization({ kind: "a2a", projectId: beta }));
      assert.deepStrictEqual(fields, {
        protocol: "a2a",
        lockedProject: { id: beta, title: "Beta" },
      });
    }),
  );
});
