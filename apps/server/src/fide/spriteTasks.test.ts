// @effect-diagnostics nodeBuiltinImport:off -- The test serves the Sprites Tasks API on a temporary Unix socket.
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createSpriteActivityLease, createSpriteTaskClient } from "./spriteTasks.ts";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createSpriteTaskClient", () => {
  it("rejects non-2xx answers with the status code", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fide-sprite-"));
    const socketPath = path.join(dir, "api.sock");
    let status = 200;
    const server = http.createServer((_req, res) => {
      res.statusCode = status;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const client = createSpriteTaskClient(socketPath);
      await expect(client.acquire("fide-active", "10m")).resolves.toBeUndefined();
      status = 500;
      await expect(client.acquire("fide-active", "10m")).rejects.toThrow(/HTTP 500/);
      status = 404;
      await expect(client.release("fide-active")).rejects.toThrow(/HTTP 404/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("createSpriteActivityLease", () => {
  it("holds the task while any thread turn or control request is active and releases when idle", async () => {
    const calls: string[] = [];
    const lease = createSpriteActivityLease(
      {
        acquire: async (name, expire) => {
          calls.push(`acquire:${name}:${expire}`);
        },
        release: async (name) => {
          calls.push(`release:${name}`);
        },
      },
      { taskName: "fide-active", expire: "10m" },
    );

    lease.setThreadActive("t1", true);
    lease.setThreadActive("t2", true);
    const endReq = lease.beginRequest();
    await flush();
    expect(calls).toEqual(["acquire:fide-active:10m"]);

    lease.setThreadActive("t1", false);
    lease.setThreadActive("t2", false);
    await flush();
    expect(calls).toEqual(["acquire:fide-active:10m"]);

    endReq();
    await flush();
    expect(calls).toEqual(["acquire:fide-active:10m", "release:fide-active"]);

    lease.setThreadActive("t3", true);
    await flush();
    expect(calls).toEqual([
      "acquire:fide-active:10m",
      "release:fide-active",
      "acquire:fide-active:10m",
    ]);

    await lease.close();
    expect(calls).toEqual([
      "acquire:fide-active:10m",
      "release:fide-active",
      "acquire:fide-active:10m",
      "release:fide-active",
    ]);
  });

  it("stays unheld after a failed acquisition, reports it, and retries on renew", async () => {
    const errors: string[] = [];
    let attempts = 0;
    const calls: string[] = [];
    const lease = createSpriteActivityLease(
      {
        acquire: async () => {
          attempts += 1;
          calls.push("acquire");
          if (attempts === 1) throw new Error("socket down");
        },
        release: async () => {
          calls.push("release");
        },
      },
      { onError: (action, error) => errors.push(`${action}:${(error as Error).message}`) },
    );

    lease.setThreadActive("t1", true);
    await flush();
    expect(errors).toEqual(["acquire:socket down"]);

    // Still not held, so becoming idle has nothing to release.
    lease.setThreadActive("t1", false);
    await flush();
    expect(calls).toEqual(["acquire"]);

    // Idle renew does nothing; active renew retries.
    lease.renew();
    await flush();
    expect(calls).toEqual(["acquire"]);
    lease.setThreadActive("t1", true);
    await flush();
    expect(calls).toEqual(["acquire", "acquire"]);

    // Now held: renew extends it, and going idle releases it.
    lease.renew();
    await flush();
    expect(calls).toEqual(["acquire", "acquire", "acquire"]);
    lease.setThreadActive("t1", false);
    await flush();
    expect(calls).toEqual(["acquire", "acquire", "acquire", "release"]);
    await lease.close();
  });

  it("keeps the task held when a release fails, and retries it", async () => {
    const errors: string[] = [];
    let releases = 0;
    const calls: string[] = [];
    const lease = createSpriteActivityLease(
      {
        acquire: async () => {
          calls.push("acquire");
        },
        release: async () => {
          releases += 1;
          calls.push("release");
          if (releases === 1) throw new Error("socket down");
        },
      },
      { onError: (action) => errors.push(action) },
    );
    lease.setThreadActive("t1", true);
    await flush();
    lease.setThreadActive("t1", false);
    await flush();
    expect(errors).toEqual(["release"]);
    // The failed release left `held` true, so the next idle transition retries it.
    lease.setThreadActive("t2", true);
    await flush();
    lease.setThreadActive("t2", false);
    await flush();
    expect(calls).toEqual(["acquire", "release", "release"]);
    await lease.close();
  });

  it("serializes overlapping acquire and release so they cannot finish out of order", async () => {
    const calls: string[] = [];
    const acquireGate = deferred();
    const lease = createSpriteActivityLease({
      acquire: async () => {
        calls.push("acquire:start");
        await acquireGate.promise;
        calls.push("acquire:end");
      },
      release: async () => {
        calls.push("release:start");
        calls.push("release:end");
      },
    });

    lease.setThreadActive("t1", true);
    await flush();
    // Idle while the acquisition is still in flight: the release must wait for it.
    lease.setThreadActive("t1", false);
    await flush();
    expect(calls).toEqual(["acquire:start"]);

    acquireGate.resolve();
    await lease.close();
    expect(calls).toEqual(["acquire:start", "acquire:end", "release:start", "release:end"]);
  });
});
