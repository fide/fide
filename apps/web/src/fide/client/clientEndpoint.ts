import type { ProjectId } from "@t3tools/contracts";
import {
  isLocalLoopbackHost,
  isPrivateNetworkHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";

export type ClientApiEndpoint =
  | {
      readonly kind: "direct";
      readonly url: string;
      /** Who can reach `url`: anyone, the user's own network, or only the computer it names. */
      readonly reach: "public" | "network" | "loopback";
    }
  /** This client reaches the environment through a relay or SSH tunnel, whose address is its own. */
  | { readonly kind: "indirect"; readonly path: string };

/**
 * Where an outside custom client sends Client API requests for a project, as far as this client
 * can tell. Only a direct connection's address is the environment's own; relay and SSH addresses are not.
 */
export function clientApiEndpoint(
  connection: { readonly targetTag: string; readonly httpBaseUrl: string },
  projectId: ProjectId,
): ClientApiEndpoint {
  const path = `/api/client/${encodeURIComponent(projectId)}`;
  if (
    connection.targetTag !== "PrimaryConnectionTarget" &&
    connection.targetTag !== "BearerConnectionTarget"
  ) {
    return { kind: "indirect", path };
  }
  const base = new URL(connection.httpBaseUrl);
  const host = base.hostname;
  const reach = isLocalLoopbackHost(host)
    ? "loopback"
    : isPrivateNetworkHost(host) || isTailnetHost(host) || isSharedAddressSpaceHost(host)
      ? "network"
      : "public";
  return { kind: "direct", url: new URL(path, base.origin).toString(), reach };
}
