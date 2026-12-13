import type { GuestMessageAttribution } from "@t3tools/contracts";

const trustedSuggestionGuestAttributions = new WeakSet<GuestMessageAttribution>();

export function markTrustedSuggestionGuestAttribution(guest: GuestMessageAttribution): void {
  trustedSuggestionGuestAttributions.add(guest);
}

export function isTrustedSuggestionGuestAttribution(
  guest: GuestMessageAttribution | undefined,
): boolean {
  return guest !== undefined && trustedSuggestionGuestAttributions.has(guest);
}
