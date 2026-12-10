interface ManagedEndpointNames {
  readonly hostname: string;
  readonly tunnelName: string;
}

// Names end in `-<hex hash suffix>`, and a hostname's zone follows its first label.
const withoutSuffix = (name: string) => name.slice(0, name.lastIndexOf("-"));

const hostnameWithoutSuffix = (hostname: string) => {
  const dot = hostname.indexOf(".");
  return `${withoutSuffix(hostname.slice(0, dot))}${hostname.slice(dot)}`;
};

/**
 * Whether an allocation's names still fit this deployment's stage and zone. An access-mode switch
 * moves an allocation to another subject but keeps the names hashed from its first one, so the hash
 * suffixes may differ; a stage or zone change still makes connect and status reject the names.
 */
export const matchesStageAndZone = (
  allocated: ManagedEndpointNames,
  requested: ManagedEndpointNames,
): boolean =>
  hostnameWithoutSuffix(allocated.hostname) === hostnameWithoutSuffix(requested.hostname) &&
  withoutSuffix(allocated.tunnelName) === withoutSuffix(requested.tunnelName);
