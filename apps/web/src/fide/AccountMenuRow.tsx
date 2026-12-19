import { useGT } from "gt-react";
import { LogOutIcon } from "lucide-react";
import { MenuItem } from "~/components/ui/menu";
import { ensureLocalApi } from "~/localApi";
import { FideLogo, T3CodeLogo } from "./FideManagementDialog";

const actionVisibility =
  "opacity-0 transition-opacity duration-150 group-hover/account:opacity-100 group-focus-within/account:opacity-100 pointer-coarse:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none";

export function AccountMenuRow({
  account,
  onManage,
  onSignOut,
  busy = false,
}: {
  readonly account: "Fide" | "T3 Code";
  readonly onManage: () => void;
  readonly onSignOut: () => Promise<void>;
  readonly busy?: boolean;
}) {
  const gt = useGT();
  const fide = account === "Fide";
  const manageLabel = fide ? gt`Manage Fide account` : gt`Manage T3 account`;
  const signOutLabel = fide ? gt`Sign out of Fide` : gt`Sign out of T3 Code`;

  async function confirmSignOut() {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      fide ? gt`Sign out of Fide?` : gt`Sign out of T3 Code?`,
      { initialFocus: "cancel" },
    );
    if (confirmed) await onSignOut();
  }

  return (
    <div className="group/account flex items-center gap-1">
      <MenuItem
        className="min-w-0 flex-1"
        aria-label={manageLabel}
        label={account}
        onClick={onManage}
      >
        {fide ? (
          <span className="flex items-center text-base">
            <FideLogo />
          </span>
        ) : (
          <T3CodeLogo />
        )}
        <span
          className={`ms-auto text-xs text-muted-foreground ${actionVisibility}`}
        >{gt`Manage`}</span>
      </MenuItem>
      <MenuItem
        aria-label={signOutLabel}
        title={signOutLabel}
        label={signOutLabel}
        disabled={busy}
        onClick={() => void confirmSignOut()}
      >
        <LogOutIcon className={`size-3.5 ${actionVisibility}`} />
      </MenuItem>
    </div>
  );
}
