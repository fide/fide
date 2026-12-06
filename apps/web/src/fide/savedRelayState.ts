import type { Discovery } from "@t3tools/client-runtime/relay";

/** Why a saved relay environment has no relay route on this device, in the words its row shows. */
export function savedRelayState(input: {
  readonly hidden: boolean;
  readonly registration: Discovery.RelayEnvironmentRegistration;
  readonly availability: Discovery.RelayEnvironmentAvailability | undefined;
  readonly discoveryFailed: boolean;
}): { readonly badge: string; readonly detail: string } {
  if (input.hidden) {
    return {
      badge: "Hidden",
      detail: "Hidden on this device. It still connects in your other browsers.",
    };
  }
  if (input.registration === "unregistered") {
    return {
      badge: "Missing",
      detail: "No longer linked to this workspace. Link it again with fide connect, or remove it.",
    };
  }
  if (input.availability === "offline") {
    return { badge: "Offline", detail: "Linked, but not online right now." };
  }
  if (
    input.availability === "error" ||
    (input.registration === "unknown" && input.discoveryFailed)
  ) {
    return { badge: "Unknown", detail: "Could not check this environment with the Fide relay." };
  }
  return {
    badge: "Not added",
    detail: "Saved to your workspace but not added on this device yet.",
  };
}
