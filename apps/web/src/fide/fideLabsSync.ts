import type { CloudLabsSettings } from "./convexApi";

// Labs switches that live in this client's settings, and the ones that live on each environment's server.
const CLIENT_LABS_KEYS = ["boringSidebarEnabled", "boringSidebarMultilineRows"] as const;
const SERVER_LABS_KEYS = [
  "guestSharingEnabled",
  "linkedEnvironmentsEnabled",
  "promptSuggestionsEnabled",
  "simlockDeviceHostsEnabled",
  "fastWorktreeCheckout",
] as const;

type ClientLabsKey = (typeof CLIENT_LABS_KEYS)[number];
type ServerLabsKey = (typeof SERVER_LABS_KEYS)[number];

export type ClientLabsPatch = Pick<CloudLabsSettings, ClientLabsKey>;
export type ServerLabsPatch = Pick<CloudLabsSettings, ServerLabsKey>;

type LabsPatchInput = { readonly [Key in keyof CloudLabsSettings]?: unknown };

export interface ServerLabsCapabilities {
  readonly fastWorktreeCheckout?: boolean;
}

/** The Labs switches in a settings patch, or null when it has none. */
export function extractLabsPatch(patch: LabsPatchInput): CloudLabsSettings | null {
  const entries = [...CLIENT_LABS_KEYS, ...SERVER_LABS_KEYS].flatMap((key) => {
    const value = patch[key];
    return typeof value === "boolean" ? [[key, value] as const] : [];
  });
  return entries.length === 0 ? null : Object.fromEntries(entries);
}

function changedKeys(
  keys: readonly (keyof CloudLabsSettings)[],
  storedLabs: CloudLabsSettings,
  lastApplied: CloudLabsSettings | undefined,
  current: CloudLabsSettings,
): CloudLabsSettings | null {
  const entries = keys.flatMap((key) => {
    const value = storedLabs[key];
    return value !== undefined && value !== lastApplied?.[key] && value !== current[key]
      ? [[key, value] as const]
      : [];
  });
  return entries.length === 0 ? null : Object.fromEntries(entries);
}

/**
 * The client switches to apply from the account. A value already applied this session is skipped,
 * so a local change whose save to the account is still in flight is not reverted.
 */
export function computeClientLabsPatch(
  storedLabs: CloudLabsSettings,
  lastApplied: CloudLabsSettings | undefined,
  currentClientSettings: CloudLabsSettings,
): ClientLabsPatch | null {
  return changedKeys(CLIENT_LABS_KEYS, storedLabs, lastApplied, currentClientSettings);
}

/**
 * The server switches to push to one connected environment. `lastAppliedForEnv` is what was
 * already pushed to it, undefined for an environment not yet synced. `fastWorktreeCheckout` is
 * only sent to servers that report supporting it.
 */
export function computeServerLabsPatch(
  storedLabs: CloudLabsSettings,
  lastAppliedForEnv: CloudLabsSettings | undefined,
  currentServerSettings: CloudLabsSettings,
  capabilities: ServerLabsCapabilities | null | undefined,
): ServerLabsPatch | null {
  const keys = SERVER_LABS_KEYS.filter(
    (key) => key !== "fastWorktreeCheckout" || capabilities?.fastWorktreeCheckout === true,
  );
  return changedKeys(keys, storedLabs, lastAppliedForEnv, currentServerSettings);
}

type FideLabsPatchSaver = (patch: CloudLabsSettings) => void;

let saver: FideLabsPatchSaver | null = null;

/** Registered while signed in, so Labs settings can save to the account without knowing about it. */
export function setFideLabsPatchSaver(next: FideLabsPatchSaver | null): void {
  saver = next;
}

/** Saves the Labs switches in a settings patch to the signed-in account; does nothing when signed out. */
export function saveFideLabsPatch(patch: LabsPatchInput): void {
  const labs = extractLabsPatch(patch);
  if (labs) saver?.(labs);
}
