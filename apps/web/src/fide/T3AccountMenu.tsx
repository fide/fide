import { useAuth } from "@clerk/react";
import { useGT } from "gt-react";
import { LogInIcon, RotateCwIcon } from "lucide-react";
import { useClerkLoadFailed } from "~/components/clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "~/components/clerk/useT3ConnectAuthPrompt";
import { MenuItem } from "~/components/ui/menu";
import { AccountMenuRow } from "./AccountMenuRow";
import { toastManager } from "~/components/ui/toast";

export default function T3AccountMenu({ onManage }: { readonly onManage: () => void }) {
  const { isLoaded, isSignedIn, signOut } = useAuth();
  const failed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const gt = useGT();

  async function signOutOfT3() {
    try {
      await signOut();
    } catch {
      toastManager.add({ type: "error", title: gt`Could not sign out of T3 Code. Try again.` });
    }
  }

  return isSignedIn && !failed ? (
    <AccountMenuRow account="T3 Code" onManage={onManage} onSignOut={signOutOfT3} />
  ) : (
    <MenuItem disabled={!isLoaded && !failed} onClick={openAuthPrompt}>
      {failed ? <RotateCwIcon /> : <LogInIcon />}
      {failed ? gt`Retry T3 Connect` : isLoaded ? gt`Sign in to T3 Connect` : gt`Loading…`}
    </MenuItem>
  );
}
