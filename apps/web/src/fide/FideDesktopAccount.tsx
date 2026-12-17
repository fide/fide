import { T, Var, useGT } from "gt-react";
import { createDesktopAuth } from "./desktopAuth";
import { LogInIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { ensureLocalApi } from "~/localApi";
import { approvalUrl, confirmationCode } from "./approval";

const origin = import.meta.env.VITE_HOSTED_APP_URL?.trim();
const auth =
  URL.canParse(origin) && new URL(origin).protocol === "https:" ? createDesktopAuth(origin) : null;

type Approval = { code: string; url: string };

export default function FideDesktopAccount() {
  if (!auth)
    return (
      <p role="alert" className="text-xs">
        <T>Set VITE_HOSTED_APP_URL to the Fide HTTPS origin to sign in.</T>
      </p>
    );
  return <Account />;
}

function Account() {
  const gt = useGT();
  const session = auth!.useSession();
  const [error, setError] = useState("");
  const [approval, setApproval] = useState<Approval | null>(null);
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving settings cancels any outstanding approval
  useEffect(() => () => current.current?.abort(), []);

  const { refetch } = session;
  const expiresAt = session.data?.session.expiresAt;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh the account indicator when the session reaches its expiry
  useEffect(() => {
    if (!expiresAt) return;
    const delay = new Date(expiresAt).getTime() - Date.now();
    if (delay > 2_147_483_647) return;
    const timer = setTimeout(() => void refetch(), Math.max(1000, delay));
    return () => clearTimeout(timer);
  }, [expiresAt, refetch]);

  async function open(url: string) {
    try {
      setError("");
      await ensureLocalApi().shell.openExternal(url);
    } catch {
      setError(gt`Could not open your browser. Try opening it again.`);
    }
  }

  async function start() {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    try {
      const { data } = await auth!.$fetch<{ requestId: string; secret: string }>(
        "/frontend/start",
        { method: "POST", body: {}, signal },
      );
      signal.throwIfAborted();
      const code = data && confirmationCode(data.requestId);
      if (!data?.secret || !code) throw new Error(gt`Could not start Fide sign-in. Try again.`);
      const url = approvalUrl(origin, data.requestId);
      setApproval({ code, url });
      await open(url);
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        signal.throwIfAborted();
        const result = await auth!.$fetch<{ status: string }>("/frontend/poll", {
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
      if (!signal.aborted)
        setError(cause instanceof Error ? cause.message : gt`Could not sign in.`);
    } finally {
      if (current.current === controller) {
        current.current = null;
        setApproval(null);
        setBusy(false);
      }
    }
  }

  async function signOut() {
    setBusy(true);
    setError("");
    try {
      const result = await auth!.signOut();
      if (result.error) throw result.error;
    } catch {
      setError(gt`Signed out locally. Could not confirm revocation with Fide.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-1 text-xs">
      {session.data ? (
        <>
          <p className="break-all px-2">
            <T>
              Fide · <Var>{session.data.user.email}</Var>
            </T>
          </p>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void signOut()}>
            <T>Sign out of Fide</T>
          </Button>
        </>
      ) : approval ? (
        <div className="grid gap-2 p-2 text-center">
          <p role="status">
            <T>Approve in your browser only if the codes match.</T>
          </p>
          <strong className="font-mono text-lg">{approval.code}</strong>
          <Button variant="outline" size="sm" onClick={() => void open(approval.url)}>
            <T>Open browser again</T>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              current.current?.abort();
              current.current = null;
              setBusy(false);
              setApproval(null);
              setError("");
            }}
          >
            <T>Cancel</T>
          </Button>
        </div>
      ) : (
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton disabled={busy || session.isPending} onClick={() => void start()}>
              <LogInIcon />
              <span>{busy ? gt`Signing in…` : gt`Sign in with Fide`}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      )}
      {error || session.error ? (
        <p className="px-2 text-destructive" role="alert">
          {error || gt`Could not load the Fide session.`}
        </p>
      ) : null}
    </div>
  );
}
