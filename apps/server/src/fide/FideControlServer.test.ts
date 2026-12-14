// @effect-diagnostics nodeBuiltinImport:off -- The test writes temporary build files.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import {
  environmentClockSkewMs,
  environmentRequestLifetimeMs,
  environmentRpcStartGuardMs,
  serverStartedRecentlyCode,
} from "./contracts.ts";
import { clerkFrontendApiUrlFromPublishableKey } from "@t3tools/shared/relayAuth";
import { applyFideCliDefaults } from "./cli.ts";
import { fideControlActiveConfig, readFideBuild, validateRpcRequest } from "./FideControlServer.ts";
import { createRequestHandler, maxRequestBodyBytes } from "./requestServer.ts";
import { generateSigningKey, signMessage, verifyMessage } from "./signatures.ts";

describe("FideControlServer", () => {
  it("defaults `fide` to Fide's home, relay, sign-in and telemetry ingest", () => {
    const env: Record<string, string | undefined> = {};
    applyFideCliDefaults(env, "/home/tester");
    expect(env).toEqual({
      T3CODE_HOME: path.join("/home/tester", ".fide"),
      T3CODE_RELAY_URL: "https://relay.fide.work",
      T3CODE_HOSTED_APP_URL: "https://fide.work",
      T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "fide-cli",
      T3CODE_CLERK_PUBLISHABLE_KEY: expect.stringMatching(/^pk_live_/),
      T3CODE_TELEMETRY_HOST: "https://ingest.fide.work",
      T3CODE_TELEMETRY_KEY: "phc_qD86Dd44vXksciza88PRpJTF5CtQoVgF9H3Rk8jMGqrr",
    });
    expect(clerkFrontendApiUrlFromPublishableKey(env.T3CODE_CLERK_PUBLISHABLE_KEY!)).toMatch(
      /^https:\/\/[^/]+$/,
    );
  });

  it("lets FIDE_* override T3CODE_*, and T3CODE_* override the defaults", () => {
    const env: Record<string, string | undefined> = {
      FIDE_HOME: "/fide/home",
      FIDE_RELAY_URL: "https://relay.fide.example",
      FIDE_TELEMETRY_ENABLED: "true",
      FIDE_ENVIRONMENT_LABEL: "My Sandbox",
      T3CODE_HOME: "/t3/home",
      T3CODE_HOSTED_APP_URL: "https://app.fide.example",
      T3CODE_ENVIRONMENT_LABEL: "Ignored Label",
      FIDE_HOSTED_APP_URL: " ",
    };
    applyFideCliDefaults(env, "/home/tester");
    expect(env.T3CODE_HOME).toBe("/fide/home");
    expect(env.T3CODE_RELAY_URL).toBe("https://relay.fide.example");
    expect(env.T3CODE_TELEMETRY_ENABLED).toBe("true");
    expect(env.T3CODE_HOSTED_APP_URL).toBe("https://app.fide.example");
    expect(env.T3CODE_ENVIRONMENT_LABEL).toBe("My Sandbox");
  });

  it("reads the packed build description, is absent from source, and refuses an invalid one", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fide-build-"));
    const file = path.join(dir, "fide-build.json");
    expect(await readFideBuild(file)).toBeUndefined();
    await fs.writeFile(
      file,
      JSON.stringify({ version: "0.1.10", gitSha: "1f1240a61a97", dirty: true }),
    );
    expect(await readFideBuild(file)).toEqual({
      version: "0.1.10",
      gitSha: "1f1240a61a97",
      dirty: true,
    });
    await fs.writeFile(file, JSON.stringify({ version: "0.1.10", gitSha: "1f1240a61a97" }));
    await expect(readFideBuild(file)).rejects.toThrow("is invalid");
    await fs.rm(dir, { recursive: true });
  });

  it("verifies Ed25519 signatures, rejects replays, enforces clock skew and startup guard, and signs answers", async () => {
    const fide = generateSigningKey();
    const server = generateSigningKey();
    const environmentId = "environment_test0000000001";
    let now = 1_700_000_000_000;
    const handle = createRequestHandler({
      environmentId,
      serverKey: server.privateKey,
      fideKey: fide.publicKey,
      now: () => now,
      run: async (req) => {
        if (req.operation === "status") {
          return {
            ok: true,
            result: { operation: "status", status: { state: "available" } },
          };
        }
        return {
          ok: true,
          result: { operation: "t3.rpc", ok: true, value: { echoed: true } },
        };
      },
    });

    const signed = (payload: Record<string, unknown>, key = fide.privateKey) => {
      const body = JSON.stringify(payload);
      return { body, sig: signMessage(key, body) };
    };

    // Unsigned or wrong key rejected with 401.
    expect((await handle("{}", undefined)).status).toBe(401);
    const wrongKey = generateSigningKey();
    const bad = signed(
      { environmentId, operation: "status", nonce: "n1", expiresAt: now + 10_000 },
      wrongKey.privateKey,
    );
    expect((await handle(bad.body, bad.sig)).status).toBe(401);

    // Oversize rejected with 413.
    expect((await handle("x".repeat(maxRequestBodyBytes + 1), "sig")).status).toBe(413);

    // Wrong environmentId rejected with 401.
    const wrongEnv = signed({
      environmentId: "environment_other000000002",
      operation: "status",
      nonce: "n2",
      expiresAt: now + 10_000,
    });
    expect((await handle(wrongEnv.body, wrongEnv.sig)).status).toBe(401);

    // Valid request succeeds, signs answer, and rejects replay of the same nonce.
    const nonce = "nonce-valid-0001";
    const okReq = signed({
      environmentId,
      operation: "status",
      nonce,
      expiresAt: now + 10_000,
    });
    const okRes = await handle(okReq.body, okReq.sig);
    expect(okRes.status).toBe(200);
    expect(okRes.signature).toBeTruthy();
    expect(verifyMessage(server.publicKey, okRes.body!, okRes.signature!)).toBe(true);
    expect(JSON.parse(okRes.body!)).toMatchObject({ ok: true, nonce, environmentId });

    const replay = await handle(okReq.body, okReq.sig);
    expect(replay.status).toBe(200);
    expect(JSON.parse(replay.body!)).toMatchObject({ ok: false });

    // Future expiry past lifetime + skew is rejected.
    const tooFar = signed({
      environmentId,
      operation: "status",
      nonce: "n3",
      expiresAt: now + environmentRequestLifetimeMs + environmentClockSkewMs + 1,
    });
    expect(JSON.parse((await handle(tooFar.body, tooFar.sig)).body!)).toMatchObject({ ok: false });

    // `t3.rpc` is refused with `server_started_recently` during startup guard window, then allowed after.
    const earlyRpc = signed({
      environmentId,
      operation: "t3.rpc",
      input: { method: "server.probe", payload: {} },
      nonce: "n4",
      expiresAt: now + 10_000,
    });
    const earlyRes = JSON.parse((await handle(earlyRpc.body, earlyRpc.sig)).body!);
    expect(earlyRes).toMatchObject({ ok: false, code: serverStartedRecentlyCode });

    now += environmentRpcStartGuardMs + 1_000;
    const laterRpc = signed({
      environmentId,
      operation: "t3.rpc",
      input: { method: "server.probe", payload: {} },
      nonce: "n5",
      expiresAt: now + 10_000,
    });
    const laterRes = JSON.parse((await handle(laterRpc.body, laterRpc.sig)).body!);
    expect(laterRes).toMatchObject({ ok: true, result: { operation: "t3.rpc", ok: true } });
  });

  it("decodes a signed `access.setMode` request and answers with its revoked sessions", async () => {
    const fide = generateSigningKey();
    const environmentId = "environment_test0000000001";
    const now = 1_700_000_000_000;
    const received: Array<unknown> = [];
    const handle = createRequestHandler({
      environmentId,
      serverKey: generateSigningKey().privateKey,
      fideKey: fide.publicKey,
      now: () => now,
      run: async (req) => {
        received.push(req.operation === "access.setMode" ? req.input : req.operation);
        return { ok: true, result: { operation: "access.setMode", revokedSessions: 2 } };
      },
    });
    const send = async (input: Record<string, unknown>, nonce: string) => {
      const body = JSON.stringify({
        environmentId,
        operation: "access.setMode",
        input,
        nonce,
        expiresAt: now + 10_000,
      });
      return handle(body, signMessage(fide.privateKey, body));
    };

    const input = { accessMode: "personal", ownerUserId: "workspace_acme:user_alice" };
    expect(JSON.parse((await send(input, "n1")).body!)).toMatchObject({
      ok: true,
      result: { operation: "access.setMode", revokedSessions: 2 },
    });
    expect((await send({ ...input, accessMode: "public" }, "n2")).status).toBe(400);
    expect(received).toEqual([input]);
  });

  it("decodes a signed `access.revokeMember` request and answers with its revoked sessions", async () => {
    const fide = generateSigningKey();
    const environmentId = "environment_test0000000001";
    const now = 1_700_000_000_000;
    const received: Array<unknown> = [];
    const handle = createRequestHandler({
      environmentId,
      serverKey: generateSigningKey().privateKey,
      fideKey: fide.publicKey,
      now: () => now,
      run: async (req) => {
        received.push(req.operation === "access.revokeMember" ? req.input : req.operation);
        return { ok: true, result: { operation: "access.revokeMember", revokedSessions: 1 } };
      },
    });
    const input = {
      workspaceUserId: "workspace_acme",
      memberUserId: "workspace_acme:user_bob",
      membershipId: "mem_1",
    };
    const body = JSON.stringify({
      environmentId,
      operation: "access.revokeMember",
      input,
      nonce: "n1",
      expiresAt: now + 10_000,
    });
    const res = await handle(body, signMessage(fide.privateKey, body));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body!)).toMatchObject({
      ok: true,
      result: { operation: "access.revokeMember", revokedSessions: 1 },
    });
    expect(received).toEqual([input]);
  });

  it("rejects unknown, streaming, and invalid-payload RPC requests before touching WS", async () => {
    const unknown = await Effect.runPromise(
      validateRpcRequest({ method: "nonexistent.method", payload: {} }),
    );
    expect(unknown).toMatchObject({ ok: false, code: "t3_rpc_unknown_method" });

    const streaming = await Effect.runPromise(
      validateRpcRequest({ method: "subscribeServerConfig", payload: {} }),
    );
    expect(streaming).toMatchObject({ ok: false, code: "t3_rpc_streaming_unsupported" });

    const badPayload = await Effect.runPromise(
      validateRpcRequest({ method: "orchestration.getThreadProjection", payload: { wrong: true } }),
    );
    expect(badPayload).toMatchObject({ ok: false, code: "t3_rpc_invalid_payload" });

    const valid = await Effect.runPromise(
      validateRpcRequest({ method: "server.probe", payload: {} }),
    );
    expect(valid.ok).toBe(true);
  });

  it("defaults FIDE_CONTROL_ACTIVE to false only when unset, and rejects an invalid value", async () => {
    const read = (env: Record<string, string>) =>
      Effect.runPromise(
        fideControlActiveConfig.pipe(
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
          Effect.result,
        ),
      );
    expect(await read({})).toMatchObject({ _tag: "Success", success: false });
    expect(await read({ FIDE_CONTROL_ACTIVE: "true" })).toMatchObject({
      _tag: "Success",
      success: true,
    });
    expect((await read({ FIDE_CONTROL_ACTIVE: "maybe" }))._tag).toBe("Failure");
  });
});
