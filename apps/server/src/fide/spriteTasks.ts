// @effect-diagnostics nodeBuiltinImport:off -- Sprites Tasks API is served over the local /.sprite/api.sock Unix socket.
import * as fs from "node:fs";
import * as http from "node:http";
import * as Effect from "effect/Effect";

export const DEFAULT_SPRITE_API_SOCKET = "/.sprite/api.sock";
export const FIDE_SPRITE_TASK_NAME = "fide-active";

export interface SpriteTaskClient {
  readonly acquire: (name: string, expire: string) => Promise<void>;
  readonly release: (name: string) => Promise<void>;
}

export function hasSpriteTaskSocket(socketPath = DEFAULT_SPRITE_API_SOCKET): boolean {
  try {
    return fs.statSync(socketPath).isSocket();
  } catch {
    return false;
  }
}

function unixRequest(
  socketPath: string,
  method: "POST" | "DELETE",
  path: string,
  body?: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        method,
        path,
        headers:
          body !== undefined
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
              }
            : undefined,
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          if (status >= 200 && status < 300) resolve();
          else
            reject(
              new Error(`Sprites task socket answered ${method} ${path} with HTTP ${status}.`),
            );
        });
      },
    );
    req.setTimeout(5_000, () => req.destroy(new Error("Sprites task socket timed out.")));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export function createSpriteTaskClient(socketPath = DEFAULT_SPRITE_API_SOCKET): SpriteTaskClient {
  return {
    acquire: (name, expire) =>
      unixRequest(socketPath, "POST", "/v1/tasks", JSON.stringify({ name, expire })),
    release: (name) => unixRequest(socketPath, "DELETE", `/v1/tasks/${encodeURIComponent(name)}`),
  };
}

/**
 * Holds a Fly.io Sprites local Task (`fide-active`) while any agent turn or signed control
 * request is active, so outbound relay traffic cannot trigger auto-suspend mid-turn.
 *
 * Transitions run one at a time, each re-reading what is wanted when it starts, so overlapping
 * calls cannot finish out of order. `held` changes only once the socket confirms it, and a
 * failed acquisition is retried by the next `renew()`.
 */
export function createSpriteActivityLease(
  client: SpriteTaskClient,
  options?: {
    readonly taskName?: string;
    readonly expire?: string;
    readonly onError?: (action: "acquire" | "release", error: unknown) => void;
  },
) {
  const taskName = options?.taskName ?? FIDE_SPRITE_TASK_NAME;
  const expire = options?.expire ?? "10m";
  const onError =
    options?.onError ??
    ((action, error) =>
      Effect.runSync(Effect.logWarning(`Sprites task ${action} of "${taskName}" failed`, error)));
  const activeThreads = new Set<string>();
  let activeRequests = 0;
  let held = false;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  const isActive = () => activeThreads.size > 0 || activeRequests > 0;

  const acquire = async () => {
    try {
      await client.acquire(taskName, expire);
      held = true;
    } catch (error) {
      onError("acquire", error);
    }
  };
  const release = async () => {
    try {
      await client.release(taskName);
      held = false;
    } catch (error) {
      onError("release", error);
    }
  };

  const enqueue = (step: () => Promise<void>) => {
    queue = queue.then(step);
    return queue;
  };

  const sync = () =>
    enqueue(async () => {
      if (closed) return;
      const shouldHold = isActive();
      if (shouldHold && !held) await acquire();
      else if (!shouldHold && held) await release();
    });

  return {
    setThreadActive(threadId: string, active: boolean) {
      if (active) activeThreads.add(threadId);
      else activeThreads.delete(threadId);
      void sync();
    },
    beginRequest() {
      activeRequests += 1;
      void sync();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        activeRequests = Math.max(0, activeRequests - 1);
        void sync();
      };
    },
    /** Extends a held task's expiry, and retries an acquisition that failed while work is active. */
    renew() {
      void enqueue(async () => {
        if (closed || !isActive()) return;
        await acquire();
      });
    },
    async close() {
      closed = true;
      activeThreads.clear();
      activeRequests = 0;
      await enqueue(async () => {
        if (held) await release();
      });
    },
  };
}
