import type { ReactNode } from "react";
import FideDesktopAccount from "./FideDesktopAccount";
import { useFideCloud } from "./useFideCloud";

export function SettingsAccountControls({ children }: { readonly children: ReactNode }) {
  const { configured } = useFideCloud();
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
