import type { ServerConfig } from "@t3tools/contracts";

/**
 * Fide servers' builds are all `0.0.0-<UTC timestamp>`, so they differ only in their prerelease,
 * which upstream's skew check drops outside nightly builds. Compare them in full.
 */
export function fideVersionComparison(
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): { readonly comparePrerelease: boolean } {
  // Upstream's update-run test fixtures build configs without capabilities.
  return { comparePrerelease: serverConfig?.environment.capabilities?.fideServer === true };
}
