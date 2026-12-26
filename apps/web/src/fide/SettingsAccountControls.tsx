import type { ReactNode } from "react";
import FideDesktopAccount from "./FideDesktopAccount";
import { useFide } from "./useFide";

export function SettingsAccountControls({ children }: { readonly children: ReactNode }) {
  const { configured } = useFide();
  if (!configured && !(window.desktopBridge && window.location.protocol === "t3code:")) {
    return children;
  }
  return (
    <>
      <FideDesktopAccount />
      {!configured ? children : null}
    </>
  );
}
