import * as Stream from "effect/Stream";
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
    const counts = WS_METHODS.fideT3ImportCounts;
    const list = WS_METHODS.fideT3ImportListThreads;
    const run = WS_METHODS.fideT3ImportRun;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof Auth.RPC_REQUIRED_SCOPES,
          typeof available | typeof scan | typeof counts | typeof list | typeof run
        > => tag !== available && tag !== scan && tag !== counts && tag !== list && tag !== run,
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
            group.toLayerHandler(counts, () =>
              Effect.sync(() => {
                calls++;
                return {
                  partial: false,
                  messages: 2,
                  attachments: 0,
                  plans: 0,
                  toolHistory: 0,
                  fileChanges: 0,
                };
              }),
            ),
            group.toLayerHandler(list, () =>
              Effect.sync(() => {
                calls++;
                return { threads: [], total: 0, hasMore: false };
              }),
            ),
            group.toLayerHandler(run, () =>
              Stream.sync(() => {
                calls++;
                return {
                  type: "complete" as const,
                  processed: 0,
                  result: {
                    projects: [],
                    importedProviders: 0,
                    importedServers: 0,
                    remainingThreads: [],
                    missingAttachments: [],
                    skippedSettings: [],
                  },
                };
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
    const listInput = { sourceProjectId: ProjectId.make("one"), t3Home: "/custom/t3" };
    yield* Effect.flip(viewer[counts]({ ...input, threadCount: 1 }));
    yield* Effect.flip(viewer[list](listInput));
    yield* Effect.flip(Stream.runDrain(viewer[run](input)));
    yield* Effect.flip(Stream.runDrain(viewer[run]({ ...input, t3Home: "/custom/t3" })));
    const operator = yield* client([
      AuthAccessWriteScope,
      AuthFilesystemReadScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ]);
    const settingsOperator = yield* client([
      AuthAccessWriteScope,
      AuthFilesystemReadScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
      AuthSettingsWriteScope,
    ]);
    yield* Effect.flip(
      Stream.runDrain(
        settingsOperator[run]({
          projects: [],
          settings: { revision: "test", providerIds: ["work"], serverIds: [] },
        }),
      ),
    );
    expect(calls).toBe(0);
    yield* operator[scan]({ t3Home: "/custom/t3" });
    yield* Stream.runDrain(operator[run]({ ...input, t3Home: "/custom/t3" }));
    yield* operator[list](listInput);
    expect((yield* operator[counts]({ ...input, threadCount: 1 })).messages).toBe(2);
    expect(calls).toBe(4);
  }),
);
