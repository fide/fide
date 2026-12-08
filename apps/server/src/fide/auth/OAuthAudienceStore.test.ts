import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, type FideEnvironmentApiKey } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../../config.ts";
// oxlint-disable-next-line no-restricted-imports -- Server-side Fide McpKeyAuth, not a forge UI client entry.
import {
  clampAccessToRuntimeMode,
  runtimeModeWithinCap,
  toMcpKeyInvocationScope,
} from "../client/McpKeyAuth.ts";
import { OAuthAudienceStore, parseOAuthResourceTarget } from "./OAuthAudienceStore.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");

const makeStore = (base: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      OAuthAudienceStore.layer.pipe(
        Layer.provideMerge(ServerConfig.ServerConfig.layerTest(process.cwd(), base)),
        Layer.provide(NodeServices.layer),
      ),
    );
    return Context.get(context, OAuthAudienceStore);
  });

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | import("effect/Path").Path | import("effect/Scope").Scope
  >,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it("parses canonical /mcp and /api/a2a/<projectId> resource targets and rejects others", () => {
  const issuer = "https://env.example.com";
  const mcpResource = "https://env.example.com/mcp";

  assert.deepStrictEqual(parseOAuthResourceTarget({ issuer, mcpResource, requested: undefined }), {
    audience: { kind: "mcp" },
    canonicalResource: mcpResource,
  });
  assert.deepStrictEqual(
    parseOAuthResourceTarget({ issuer, mcpResource, requested: "https://env.example.com/mcp/" }),
    { audience: { kind: "mcp" }, canonicalResource: mcpResource },
  );
  assert.deepStrictEqual(
    parseOAuthResourceTarget({
      issuer,
      mcpResource,
      requested: "https://env.example.com/api/a2a/project-a",
    }),
    {
      audience: { kind: "a2a", projectId: projectA },
      canonicalResource: "https://env.example.com/api/a2a/project-a",
    },
  );
  assert.isUndefined(
    parseOAuthResourceTarget({
      issuer,
      mcpResource,
      requested: "https://other.example.com/api/a2a/project-a",
    }),
  );
  assert.isUndefined(
    parseOAuthResourceTarget({
      issuer,
      mcpResource,
      requested: "https://env.example.com/api/unknown",
    }),
  );
});

it.effect(
  "persists audience and project sets and drops deleted projects without opening scope",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const base = yield* fs.makeTempDirectoryScoped();
        const store = yield* makeStore(base);

        yield* store.record({
          sessionId: "sess-env",
          audience: { kind: "mcp" },
          projectIds: null,
        });
        yield* store.record({
          sessionId: "sess-multi",
          audience: { kind: "mcp" },
          projectIds: [projectA, projectB],
        });
        yield* store.record({
          sessionId: "sess-a2a",
          audience: { kind: "a2a", projectId: projectB },
          projectIds: [projectB],
        });

        const reopened = yield* makeStore(base);
        assert.deepStrictEqual(
          yield* reopened.get("sess-multi"),
          Option.some({
            sessionId: "sess-multi",
            audience: { kind: "mcp" },
            projectIds: [projectA, projectB],
          }),
        );

        yield* reopened.retainProjects([projectA]);
        assert.deepStrictEqual(
          yield* reopened.get("sess-env"),
          Option.some({
            sessionId: "sess-env",
            audience: { kind: "mcp" },
            projectIds: null,
          }),
        );
        assert.deepStrictEqual(
          yield* reopened.get("sess-multi"),
          Option.some({
            sessionId: "sess-multi",
            audience: { kind: "mcp" },
            projectIds: [projectA],
          }),
        );
        // Empty project list fails closed; it never turns into null (whole environment).
        assert.deepStrictEqual(
          yield* reopened.get("sess-a2a"),
          Option.some({
            sessionId: "sess-a2a",
            audience: { kind: "a2a", projectId: projectB },
            projectIds: [],
          }),
        );
      }),
    ),
);

it("clamps caller access against ceiling and maps Environment API keys to McpInvocationScope", () => {
  assert.strictEqual(clampAccessToRuntimeMode("read-only", "full-access"), null);
  assert.strictEqual(clampAccessToRuntimeMode("auto", "full-access"), "auto");
  assert.strictEqual(
    clampAccessToRuntimeMode("full-access", "approval-required"),
    "approval-required",
  );
  assert.isTrue(runtimeModeWithinCap("approval-required", "auto"));
  assert.isFalse(runtimeModeWithinCap("full-access", "auto"));

  const multiKey: FideEnvironmentApiKey = {
    id: "0123456789abcdef",
    name: "Frontend+Backend",
    prefix: "fide_proj_0123456789abcdef_",
    scope: { kind: "projects", projectIds: [projectA, projectB] },
    threadVisibility: "own-threads",
    accessLevel: "auto",
    createdAt: "2026-12-07T00:00:00.000Z",
  };
  const scope = toMcpKeyInvocationScope({
    environmentId: EnvironmentId.make("env-1"),
    key: multiKey,
    issuedAt: 123,
  });
  assert.strictEqual(scope.keyId, multiKey.id);
  assert.strictEqual(scope.ownThreadsOnly, true);
  assert.deepStrictEqual(scope.projectScope, new Set([projectA, projectB]));
  assert.strictEqual(scope.client?.access, "auto");
});
