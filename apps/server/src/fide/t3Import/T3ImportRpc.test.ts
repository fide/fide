import { expect, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  ProjectId,
  WsRpcGroup,
  WS_METHODS,
} from "@t3tools/contracts";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Auth from "../../auth/RpcAuthorization.ts";

it.effect("checks access before scanning, importing or enabling groups", () =>
  Effect.gen(function* () {
    const available = WS_METHODS.fideT3ImportAvailable;
    const scan = WS_METHODS.fideT3ImportScan;
    const run = WS_METHODS.fideT3ImportRun;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof Auth.RPC_REQUIRED_SCOPES,
          typeof available | typeof scan | typeof run
        > => tag !== available && tag !== scan && tag !== run,
      ),
    );
    let calls = 0;
    const client = (scopes: Parameters<typeof Auth.layer>[0]) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(available, () =>
              Effect.sync(() => {
                calls++;
                return true;
              }),
            ),
            group.toLayerHandler(scan, () =>
              Effect.sync(() => {
                calls++;
                return null;
              }),
            ),
            group.toLayerHandler(run, () =>
              Effect.sync(() => {
                calls++;
                return { projects: [] };
              }),
            ),
            Auth.layer(scopes),
          ),
        ),
      );
    const input = {
      projects: [{ sourceProjectId: ProjectId.make("one"), revision: "review" }],
    } as const;
    const viewer = yield* client([AuthOrchestrationReadScope]);
    yield* Effect.flip(viewer[available]({}));
    yield* Effect.flip(viewer[available]({ t3Home: "/custom/t3" }));
    yield* Effect.flip(viewer[scan]({}));
    yield* Effect.flip(viewer[scan]({ t3Home: "/custom/t3" }));
    yield* Effect.flip(viewer[run](input));
    yield* Effect.flip(viewer[run]({ ...input, t3Home: "/custom/t3" }));
    const operator = yield* client([
      AuthAccessWriteScope,
      AuthFilesystemReadScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ]);
    expect(yield* Effect.flip(operator[run]({ ...input, enableThreadGroups: true }))).toMatchObject(
      { requiredPermission: AuthSettingsWriteScope },
    );
    expect(calls).toBe(0);
    yield* operator[scan]({ t3Home: "/custom/t3" });
    yield* operator[run]({ ...input, t3Home: "/custom/t3" });
    expect(calls).toBe(2);
  }),
);
