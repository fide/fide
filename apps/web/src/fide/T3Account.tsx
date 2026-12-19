import { useAuth } from "@clerk/react";
import { useGT, useMessages } from "gt-react";
import { CircleUserIcon, ShieldIcon } from "lucide-react";
import { lazy, type ReactNode } from "react";
import {
  T3_CONNECT_ACCOUNT_PAGES,
  type T3ConnectAccountPageUrl,
} from "~/components/clerk/T3ConnectAccountPages";
import { useT3ConnectAuthPrompt } from "~/components/clerk/useT3ConnectAuthPrompt";
import { useClerkLoadFailed } from "~/components/clerk/clerkLoadFailure";

const ClerkProfile = lazy(() => import("./ClerkProfile"));
export type T3Page = "t3-profile" | "t3-security" | T3ConnectAccountPageUrl;

export interface T3AccountState {
  readonly userId: string | null | undefined;
  readonly failed: boolean;
  readonly loading: boolean;
  readonly signIn: () => void;
  readonly pages: readonly {
    readonly id: T3Page;
    readonly label: string;
    readonly icon: ReactNode;
    readonly content: ReactNode;
  }[];
}

export default function T3Account({
  children,
}: {
  readonly children: (state: T3AccountState) => ReactNode;
}) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const failed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const gt = useGT();
  const m = useMessages();
  return children({
    userId,
    failed,
    loading: !isLoaded && !failed,
    signIn: openAuthPrompt,
    pages: isSignedIn
      ? [
          {
            id: "t3-profile",
            label: gt`Profile`,
            icon: <CircleUserIcon />,
            content: <ClerkProfile />,
          },
          {
            id: "t3-security",
            label: gt`Security`,
            icon: <ShieldIcon />,
            content: <ClerkProfile security />,
          },
          ...T3_CONNECT_ACCOUNT_PAGES.map((page) => ({
            id: page.url,
            label: m(page.label),
            icon: page.icon,
            content: page.content,
          })),
        ]
      : [],
  });
}
