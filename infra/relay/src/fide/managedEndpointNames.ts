import {
  MANAGED_ENDPOINT_KEY_PATTERN,
  managedEndpointHostname,
  managedEndpointTunnelName,
  managedEndpointTunnelNamePrefix,
} from "../deploymentConfig.ts";

interface ManagedEndpointDeployment {
  readonly namespace: string;
  readonly baseDomain: string;
}

interface ManagedEndpointNames {
  readonly hostname: string;
  readonly tunnelName: string;
}

/**
 * Whether an allocation's names still fit this deployment's stage and zone. An access-mode switch
 * moves an allocation to another subject but keeps the names hashed from its first one, so the key
 * may differ from the current subject's hash; stage/zone changes and mismatched keys are rejected.
 */
export const matchesStageAndZone = (
  deployment: ManagedEndpointDeployment,
  allocated: ManagedEndpointNames,
): boolean => {
  const prefix = managedEndpointTunnelNamePrefix(deployment.namespace);
  if (!allocated.tunnelName.startsWith(prefix)) return false;
  const key = allocated.tunnelName.slice(prefix.length);
  if (!MANAGED_ENDPOINT_KEY_PATTERN.test(key)) return false;
  return (
    allocated.tunnelName === managedEndpointTunnelName(deployment.namespace, key) &&
    allocated.hostname === managedEndpointHostname(deployment.namespace, deployment.baseDomain, key)
  );
};
