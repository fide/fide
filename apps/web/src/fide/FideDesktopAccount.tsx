import { T, useGT } from "gt-react";
import { LogInIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "~/components/ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { FideWorkspaceSelector } from "./FideAccountMenu";
import { useFideCloud } from "./useFideCloud";
import { useFideDesktopSignIn } from "./useFideDesktopSignIn";

export default function FideDesktopAccount() {
  const { configured } = useFideCloud();
  if (!configured) {
    return (
      <p role="alert" className="text-xs">
        <T>Set VITE_HOSTED_APP_URL to the Fide HTTPS origin to sign in.</T>
      </p>
    );
  }
  return <Account />;
}

function Account() {
  const gt = useGT();
  const { session } = useFideCloud();

  const { refetch, expiresAt } = session;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh the account indicator when the session reaches its expiry
  useEffect(() => {
    if (!expiresAt) return;
    const delay = new Date(expiresAt).getTime() - Date.now();
    if (delay > 2_147_483_647) return;
    const timer = setTimeout(() => void refetch(), Math.max(1000, delay));
    return () => clearTimeout(timer);
  }, [expiresAt, refetch]);

  return (
    <div className="grid grid-cols-1 gap-1 text-xs">
      <FideWorkspaceSelector onBackdrop={false} fullWidth />
      {session.error ? (
        <p className="px-2 text-destructive" role="alert">{gt`Could not load the Fide session.`}</p>
      ) : null}
    </div>
  );
}

export function FideAccountSignIn() {
  const gt = useGT();
  const { session } = useFideCloud();
  const { approval, busy, error, start, cancel, openBrowser } = useFideDesktopSignIn();
  return (
    <div className="grid grid-cols-1 gap-1 text-xs">
      {approval ? (
        <div className="grid gap-2 p-2 text-center">
          <p role="status">
            <T>Approve in your browser only if the codes match.</T>
          </p>
          <strong className="font-mono text-lg">{approval.code}</strong>
          <Button variant="outline" size="sm" onClick={() => void openBrowser(approval.url)}>
            <T>Open browser again</T>
          </Button>
          <Button variant="ghost" size="sm" onClick={cancel}>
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
