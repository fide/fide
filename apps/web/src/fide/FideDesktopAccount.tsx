import { T, useGT } from "gt-react";
import { LogInIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { FideManagementDialog } from "./FideManagementDialog";
import { useFideCloud } from "./FideCloudProvider";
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
  const [managing, setManaging] = useState(false);
  const { session } = useFideCloud();
  const { approval, busy, error, start, cancel, openBrowser, signOut } = useFideDesktopSignIn();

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
    <div className="grid gap-1 text-xs">
      {session.user ? (
        <>
          <p className="break-all px-2">{session.user.email}</p>
          <Button variant="outline" size="sm" onClick={() => setManaging(true)}>
            <T>Manage Fide</T>
          </Button>
          <FideManagementDialog open={managing} onClose={() => setManaging(false)} />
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
