import { CloudIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  FIDE_SANDBOX_MODE_CARD,
  FideNewSandbox,
  fideCloudSandboxesAvailable,
} from "./FideNewSandbox";
import { FideRemoteConnectionInstructions } from "./FideRemoteConnectionInstructions";

export type FideBackendMode = "cloud" | "remote" | "ssh";

const DEFAULT_BACKEND_MODE: FideBackendMode = fideCloudSandboxesAvailable ? "cloud" : "remote";

export interface FideAddEnvironmentDialogState {
  readonly savedBackendMode: FideBackendMode;
  readonly setSavedBackendMode: (mode: FideBackendMode) => void;
  readonly resetBackendMode: () => void;
  readonly sandboxModeCard: {
    readonly mode: "cloud";
    readonly title: string;
    readonly description: string;
    readonly icon: ReactNode;
  } | null;
  readonly remoteFooter: ReactNode;
}

export function FideAddEnvironmentBody(props: {
  readonly mode: FideBackendMode;
  readonly onCreated: () => void;
  readonly children: ReactNode;
}) {
  return props.mode === "cloud" ? <FideNewSandbox onCreated={props.onCreated} /> : props.children;
}

/**
 * Adds Fide's optional cloud sandbox mode and remote connection instructions to
 * upstream's AddEnvironmentDialog.
 */
export function useFideAddEnvironmentDialog(options: {
  readonly hasRouteTarget: boolean;
  readonly hasPrefill: boolean;
}): FideAddEnvironmentDialogState {
  const { hasRouteTarget, hasPrefill } = options;
  const [selectedBackendMode, setSavedBackendMode] = useState<FideBackendMode>(
    hasPrefill ? "remote" : DEFAULT_BACKEND_MODE,
  );
  // A route or prefilled machine joins an existing machine, not a new cloud sandbox.
  const savedBackendMode: FideBackendMode =
    selectedBackendMode === "cloud" && (hasRouteTarget || hasPrefill)
      ? "remote"
      : selectedBackendMode;
  const canShowFideExtras = !hasRouteTarget && !hasPrefill;

  return {
    savedBackendMode,
    setSavedBackendMode,
    resetBackendMode: () => setSavedBackendMode(hasPrefill ? "remote" : DEFAULT_BACKEND_MODE),
    sandboxModeCard:
      fideCloudSandboxesAvailable && canShowFideExtras
        ? {
            mode: "cloud",
            title: FIDE_SANDBOX_MODE_CARD.title,
            description: FIDE_SANDBOX_MODE_CARD.description,
            icon: <CloudIcon aria-hidden className="size-4" />,
          }
        : null,
    remoteFooter: canShowFideExtras ? <FideRemoteConnectionInstructions /> : null,
  };
}
