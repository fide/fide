import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { approvalUrl, confirmationCode } from "./approval";
import { useFideCloud } from "./FideCloudProvider";

export interface FideApprovalState {
  readonly code: string;
  readonly url: string;
}

export function useFideDesktopSignIn() {
  const gt = useGT();
  const { auth, origin, session, signOut: cloudSignOut } = useFideCloud();
  const [error, setError] = useState("");
  const [approval, setApproval] = useState<FideApprovalState | null>(null);
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unmount cancels any in-flight browser approval poll
  useEffect(() => () => current.current?.abort(), []);

  const openBrowser = async (url: string) => {
    try {
      setError("");
      await ensureLocalApi().shell.openExternal(url);
    } catch {
      setError(gt`Could not open your browser. Try opening it again.`);
    }
  };

  const cancel = () => {
    current.current?.abort();
    current.current = null;
    setBusy(false);
    setApproval(null);
    setError("");
  };

  const start = async () => {
    if (!auth || !origin || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    try {
      const { data } = await auth.$fetch<{ requestId: string; secret: string }>("/frontend/start", {
        method: "POST",
        body: {},
        signal,
      });
      signal.throwIfAborted();
      const code = data && confirmationCode(data.requestId);
      if (!data?.secret || !code) throw new Error(gt`Could not start Fide sign-in. Try again.`);
      const url = approvalUrl(origin, data.requestId);
      setApproval({ code, url });
      await openBrowser(url);
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        signal.throwIfAborted();
        const result = await auth.$fetch<{ status: string }>("/frontend/poll", {
          method: "POST",
          body: { secret: data.secret },
          signal,
        });
        signal.throwIfAborted();
        switch (result.data?.status) {
          case "pending":
            continue;
          case "denied":
            throw new Error(gt`Fide sign-in was denied.`);
          case "expired":
            throw new Error(gt`Fide sign-in expired. Start again.`);
          case "approved":
            setError("");
            setApproval(null);
            await session.refetch();
            return;
          default:
            throw new Error(gt`Could not check Fide sign-in. Try again.`);
        }
      }
    } catch (cause) {
      if (!signal.aborted) {
        setError(cause instanceof Error ? cause.message : gt`Could not sign in.`);
      }
    } finally {
      if (current.current === controller) {
        current.current = null;
        setApproval(null);
        setBusy(false);
      }
    }
  };

  const signOut = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await cloudSignOut();
      if (result.error) throw result.error;
    } catch {
      setError(gt`Signed out locally. Could not confirm revocation with Fide.`);
    } finally {
      setBusy(false);
    }
  };

  return { approval, busy, error, start, cancel, openBrowser, signOut };
}
