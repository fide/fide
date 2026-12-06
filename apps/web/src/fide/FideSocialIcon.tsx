import { useRenderedAppearance } from "~/hooks/useTheme";
import appleLight from "./assets/apple-light.svg?url";
import appleDark from "./assets/apple-dark.svg?url";
import githubLight from "./assets/github-light.svg?url";
import githubDark from "./assets/github-dark.svg?url";
import google from "./assets/google.svg?url";
import microsoft from "./assets/microsoft.svg?url";

const icons = {
  apple: { light: appleLight, dark: appleDark },
  github: { light: githubLight, dark: githubDark },
  google: { light: google, dark: google },
  microsoft: { light: microsoft, dark: microsoft },
};

export function FideSocialIcon({ provider }: { provider: keyof typeof icons }) {
  const appearance = useRenderedAppearance();
  return (
    <img
      src={icons[provider][appearance]}
      alt=""
      aria-hidden="true"
      width={16}
      height={16}
      className="size-4 shrink-0"
    />
  );
}
