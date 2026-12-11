import { useFideSession } from "@fide-work/auth/react";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useEffectEvent, useRef } from "react";

import { isConnectedWithConfig } from "~/components/settings/scopedSettings";
import { toastManager } from "~/components/ui/toast";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import { useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { type CloudLabsSettings, cloudApi, cloudErrorMessage } from "./convexApi";
import {
  computeClientLabsPatch,
  computeServerLabsPatch,
  extractLabsPatch,
  setFideLabsPatchSaver,
} from "./fideLabsPatch";
import { useSignedInQuery } from "./useSignedInQuery";

interface AppliedLabs {
  readonly userId: string;
  clientLabs: CloudLabsSettings;
  readonly environments: Map<EnvironmentId, CloudLabsSettings>;
}

/** What this session already applied for the user; a different user starts over. */
function appliedFor(ref: { current: AppliedLabs | null }, userId: string): AppliedLabs {
  if (ref.current?.userId !== userId) {
    ref.current = { userId, clientLabs: {}, environments: new Map() };
  }
  return ref.current;
}

/**
 * Keeps the signed-in user's Labs switches on their Fide account in step with this client and with
 * every connected environment they can change settings on.
 */
export function FideLabsSync() {
  const session = useFideSession();
  const convex = useConvexAuth();
  const authenticated =
    !session.isPending &&
    !session.error &&
    !!session.data &&
    !convex.isLoading &&
    convex.isAuthenticated;
  const userId = authenticated ? session.data?.user.id : undefined;
  const labs = useSignedInQuery(cloudApi.userSettings.get, authenticated ? {} : "skip")?.labs;
  const updateLabs = useMutation(cloudApi.userSettings.updateLabs);
  const clientHydrated = useClientSettingsHydrated();
  const { environments } = useEnvironments();
  const connected = environments.filter(isConnectedWithConfig);
  const writable = useEnvironmentsWithScope(connected, AuthSettingsWriteScope);
  const updateServerSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const applied = useRef<AppliedLabs | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the account save for Labs switches only while signed in
  useEffect(() => {
    if (!authenticated) return;
    setFideLabsPatchSaver((patch) => {
      updateLabs({ patch }).catch((cause: unknown) => {
        toastManager.add({
          type: "warning",
          title: "Labs setting not saved",
          description: cloudErrorMessage(cause, "Could not save Labs setting to your Fide account."),
        });
      });
    });
    return () => setFideLabsPatchSaver(null);
  }, [authenticated, updateLabs]);

  const syncClient = useEffectEvent((userId: string, stored: CloudLabsSettings) => {
    const state = appliedFor(applied, userId);
    const patch = computeClientLabsPatch(stored, state.clientLabs, getClientSettings());
    state.clientLabs = { ...state.clientLabs, ...extractLabsPatch(stored) };
    if (patch) void updateClientSettings(patch);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the account's Labs switches to this client's persisted settings
  useEffect(() => {
    if (!userId) {
      applied.current = null;
      return;
    }
    if (labs && clientHydrated) syncClient(userId, labs);
  }, [userId, labs, clientHydrated]);

  const pushServerPatch = useEffectEvent(
    (
      state: AppliedLabs,
      environmentId: EnvironmentId,
      label: string,
      previous: CloudLabsSettings | undefined,
      patch: NonNullable<ReturnType<typeof computeServerLabsPatch>>,
    ) => {
      void updateServerSettings({ environmentId, input: { patch } }).then((result) => {
        if (result._tag === "Success") return;
        if (isAtomCommandInterrupted(result)) {
          if (applied.current === state) {
            if (previous) state.environments.set(environmentId, previous);
            else state.environments.delete(environmentId);
          }
          return;
        }
        toastManager.add({
          type: "warning",
          title: "Labs settings not applied",
          description: `Could not apply your Labs settings on ${label}.`,
        });
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the account's Labs switches to environments as they connect or change
  useEffect(() => {
    if (!userId || !labs) return;
    const state = appliedFor(applied, userId);
    const connectedIds = new Set(connected.map(({ environmentId }) => environmentId));
    for (const environmentId of state.environments.keys()) {
      if (!connectedIds.has(environmentId)) state.environments.delete(environmentId);
    }
    for (const { environmentId, label, serverConfig } of connected) {
      if (!serverConfig || !writable.has(environmentId)) continue;
      const previous = state.environments.get(environmentId);
      const patch = computeServerLabsPatch(
        labs,
        previous,
        serverConfig.settings,
        serverConfig.environment.capabilities,
      );
      // A failed push is not retried until the environment reconnects, so a server that rejects it cannot loop.
      state.environments.set(environmentId, { ...previous, ...extractLabsPatch(labs) });
      if (!patch) continue;
      pushServerPatch(state, environmentId, label, previous, patch);
    }
  }, [userId, labs, connected, writable]);

  return null;
}
