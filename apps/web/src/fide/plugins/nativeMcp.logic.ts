import type {
  FideNativeMcpConfigIssue,
  FideNativeMcpProvider,
  FideNativeMcpServer,
} from "@t3tools/contracts";

const PROVIDER_LABELS: Record<FideNativeMcpProvider, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  cursor: "Cursor",
  kiro: "Kiro",
  pi: "Pi",
  antigravity: "Antigravity",
  fx: "fx",
};

export const nativeMcpProviderLabel = (provider: FideNativeMcpProvider) =>
  PROVIDER_LABELS[provider];

export const nativeMcpScopeLabel = (scope: FideNativeMcpServer["scope"]) =>
  scope === "project" ? "Project" : "User";

export const nativeMcpTransportLabel = (transport: FideNativeMcpServer["transportType"]) =>
  transport === "stdio" ? "Command" : "URL";

const compareText = (left: string, right: string) =>
  left.localeCompare(right, undefined, { sensitivity: "base" });

/** Project entries first (they apply to the open project), then by name, provider, and file. */
export const sortNativeMcpServers = (
  servers: readonly FideNativeMcpServer[],
): readonly FideNativeMcpServer[] =>
  servers.toSorted(
    (left, right) =>
      (left.scope === right.scope ? 0 : left.scope === "project" ? -1 : 1) ||
      compareText(left.name, right.name) ||
      compareText(nativeMcpProviderLabel(left.provider), nativeMcpProviderLabel(right.provider)) ||
      compareText(left.filePath, right.filePath),
  );

export const sortNativeMcpIssues = (
  issues: readonly FideNativeMcpConfigIssue[],
): readonly FideNativeMcpConfigIssue[] =>
  issues.toSorted(
    (left, right) =>
      compareText(nativeMcpProviderLabel(left.provider), nativeMcpProviderLabel(right.provider)) ||
      compareText(left.filePath, right.filePath),
  );

export interface NativeMcpPermissions {
  readonly providersManage: boolean;
  readonly settingsWrite: boolean;
  readonly filesystemWrite: boolean;
}

/** Mirrors the scopes the server requires for each native MCP request. */
export const nativeMcpActions = (permissions: NativeMcpPermissions) => {
  const copy = permissions.settingsWrite && permissions.providersManage;
  return {
    inspect: permissions.providersManage,
    copy,
    move: copy && permissions.filesystemWrite,
    remove: permissions.filesystemWrite,
  };
};

/** What a Move or Copy into Fide will do, as plain sentences for the confirmation dialog. */
export const nativeMcpTransferNotes = (
  server: Pick<FideNativeMcpServer, "hasSecrets" | "filePath" | "droppedKeys">,
  removeFromProvider: boolean,
): readonly string[] => [
  ...(server.hasSecrets
    ? ["Environment variables and HTTP headers will be stored in this environment's secret store."]
    : []),
  ...(server.droppedKeys !== undefined && server.droppedKeys.length > 0
    ? [`Fide doesn't keep these provider settings: ${server.droppedKeys.join(", ")}.`]
    : []),
  ...(removeFromProvider
    ? [
        `Saves to Fide first, then removes this entry from ${server.filePath} (keeping a .bak backup).`,
      ]
    : []),
];
