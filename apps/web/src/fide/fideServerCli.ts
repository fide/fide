import type { ServerConfig } from "@t3tools/contracts";

export function isFideServer(
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): boolean {
  // Upstream's update-run test fixtures build configs without capabilities.
  return serverConfig?.environment.capabilities?.fideServer === true;
}

/** Fide servers ship as the `fide` package; stock T3 servers keep upstream's `t3@` text. */
export function reconnectedOnFideVersionText(version: string): string {
  return `Reconnected on fide@${version}.`;
}
