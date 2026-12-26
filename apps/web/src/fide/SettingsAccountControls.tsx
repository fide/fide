import type { ComponentType } from "react";
import FideDesktopAccount from "./FideDesktopAccount";
import { useFide } from "./useFide";

export function SettingsAccountControls({ Original }: { readonly Original: ComponentType }) {
  const { configured } = useFide();
  if (!configured && !(window.desktopBridge && window.location.protocol === "t3code:")) {
    return <Original />;
  }
  return (
    <>
      <FideDesktopAccount />
      {!configured ? <Original /> : null}
    </>
  );
}
