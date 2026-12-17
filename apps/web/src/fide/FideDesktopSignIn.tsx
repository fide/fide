import { useFideAuth } from "@fide-work/auth/react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { ensureLocalApi } from "~/localApi";
import { fideCloudOrigin } from "./cloudConfig";
import { frontendConfirmationCode } from "./fideConnect";

type RequestDetails = { requestId: string; secret: string; expiresAt: number };

async function requestApproval(
  authClient: ReturnType<typeof useFideAuth>["authClient"],
  signal: AbortSignal,
  showCode: (code: string) => void,
) {
  const request = await authClient.$fetch<RequestDetails>("/frontend/start", {
    method: "POST",
    body: {},
    signal,
  });
  signal.throwIfAborted();
  const data = request.data;
  const code = data && frontendConfirmationCode(data.requestId);
  if (!data || !code || !data.secret || !Number.isFinite(data.expiresAt))
    throw new Error("Could not start Fide sign-in. Check the desktop connection and try again.");
  const url = new URL("/connect/device", fideCloudOrigin());
  url.searchParams.set("frontend", data.requestId);
  showCode(code);
  await ensureLocalApi().shell.openExternal(url.href);
  while (!signal.aborted && Date.now() < data.expiresAt) {
    await new Promise<void>((resolve) => setTimeout(resolve, 3000));
    signal.throwIfAborted();
    const result = await authClient.$fetch<{ status: string }>("/frontend/poll", {
      method: "POST",
      body: { secret: data.secret },
      signal,
    });
    if (result.data?.status === "approved") return;
    if (result.data?.status === "denied") throw new Error("Sign-in was denied.");
    if (result.data?.status !== "pending")
      throw new Error("Could not check sign-in. Please try again.");
  }
  throw new Error("Sign-in expired. Please try again.");
}

export function FideDesktopSignIn() {
  const { authClient } = useFideAuth();
  const current = useRef<AbortController | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closing the dialog stops outstanding authorization requests
  useEffect(() => () => current.current?.abort(), []);

  async function start() {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setCode("");
    setError(null);
    try {
      await requestApproval(authClient, signal, setCode);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "Could not sign in.");
    }
    if (current.current === controller) {
      current.current = null;
      setCode(null);
    }
  }

  return (
    <div className="grid gap-3 text-center">
      {code === null ? (
        <Button onClick={() => void start()}>Sign in with Fide</Button>
      ) : (
        <>
          <p role="status" className="text-sm">
            {code ? "Approve in your browser only if the codes match." : "Opening your browser…"}
          </p>
          <strong className="font-mono text-xl">{code}</strong>
          <Button
            variant="outline"
            onClick={() => {
              current.current?.abort();
              current.current = null;
              setCode(null);
            }}
          >
            Cancel
          </Button>
        </>
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Sign in again after an hour or when this window reloads.
      </p>
    </div>
  );
}
