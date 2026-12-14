import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthMcpClientAccess,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  WS_METHODS,
  mcpClientScopes,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isMcpClientAccess = Schema.is(AuthMcpClientAccess);

/** Scopes for the `fide.*` RPCs; RpcAuthorization.ts spreads them into its map. */
export const FIDE_RPC_REQUIRED_SCOPES = {
  [WS_METHODS.fideT3ImportAvailable]: AuthAccessWriteScope,
  [WS_METHODS.fideT3ImportScan]: AuthAccessWriteScope,
  [WS_METHODS.fideT3ImportCounts]: AuthAccessWriteScope,
  [WS_METHODS.fideT3ImportListThreads]: AuthAccessWriteScope,
  [WS_METHODS.fideT3ImportRun]: AuthAccessWriteScope,
  // Provenance of a thread the caller can already read, so it needs no import permission.
  [WS_METHODS.fideT3ImportThreadOrigin]: AuthOrchestrationReadScope,
  // Installing a plugin chooses commands for the host to run, as saving a project script does.
  // The list and overlaps use the write scope too: no AuthSettingsReadScope exists, and it powers Settings > Plugins.
  [WS_METHODS.fidePluginsList]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsOverlaps]: AuthSettingsWriteScope,
  // Preparing fetches with the environment's source control credential.
  [WS_METHODS.fidePluginsPrepare]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsExportBundle]: AuthFilesystemReadScope,
  [WS_METHODS.fidePluginsPrepareBundle]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsDiscard]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsInstall]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsUninstall]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsSetProjectEnabled]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsUpdateInputs]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsApproveHooks]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsRetry]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsOAuthStart]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsOAuthComplete]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsOAuthWait]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsOAuthSignOut]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsListFiles]: AuthFilesystemReadScope,
  [WS_METHODS.fidePluginsSetServerEnabled]: AuthProvidersManageScope,

  [WS_METHODS.fidePluginsSetToolEnabled]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginViewAccess]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginOpenView]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginWatchView]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginViewCall]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginGrantEditAccess]: AuthFilesystemWriteScope,
  [WS_METHODS.fidePluginsListConnections]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsBindConnection]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsUnbindConnection]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsCheckConnectionDrift]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginsCallTool]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginsWriteSkillFile]: AuthFilesystemWriteScope,
  [WS_METHODS.fidePluginsCreateSkill]: AuthFilesystemWriteScope,
  [WS_METHODS.fidePluginsDeleteSkill]: AuthFilesystemWriteScope,
  [WS_METHODS.fidePluginsReadFile]: AuthFilesystemReadScope,
  [WS_METHODS.fidePluginsNativeMcpIcons]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginsListNativeMcp]: AuthFilesystemReadScope,
  [WS_METHODS.fidePluginsInspectNativeMcp]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginsCallNativeMcpTool]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginsRemoveNativeMcp]: AuthFilesystemWriteScope,
  [WS_METHODS.fidePluginsSetNativeMcpEnabled]: AuthFilesystemWriteScope,
  [WS_METHODS.fidePluginsMoveNativeMcpToFide]: AuthSettingsWriteScope,
  [WS_METHODS.fidePluginsSetToolOverride]: AuthProvidersManageScope,
  [WS_METHODS.fidePluginsInspectMcpServer]: AuthProvidersManageScope,
  // An Environment API key lets an outside app run turns in a project: a credential, like a guest link.
  [WS_METHODS.fideClientList]: AuthAccessReadScope,
  [WS_METHODS.fideA2aConfigure]: AuthAccessWriteScope,
  [WS_METHODS.fideA2aRemove]: AuthAccessWriteScope,
  [WS_METHODS.fideEnvironmentApiKeyCreate]: AuthAccessWriteScope,
  [WS_METHODS.fideEnvironmentApiKeyUpdate]: AuthAccessWriteScope,
  [WS_METHODS.fideEnvironmentApiKeyRevoke]: AuthAccessWriteScope,
  // Which built-in tools agents get, like other Settings → Tools changes; no read scope exists.
  [WS_METHODS.fideToolsGetBuiltinPolicy]: AuthSettingsWriteScope,
  [WS_METHODS.fideToolsSetBuiltinPolicy]: AuthSettingsWriteScope,
  // The handler also limits the new scopes to the caller's own.
  [WS_METHODS.fideAuthUpdateClientSessionScopes]: AuthAccessWriteScope,
  // Unsharing cuts teammates off; the handler also requires the owner.
  [WS_METHODS.fideAccessSetMode]: AuthAccessWriteScope,
  // The caller's own provider eligibility, which the model picker and provider setup show.
  [WS_METHODS.fideProvidersEligibility]: AuthOrchestrationReadScope,
  // Pending teammate message suggestions on shared environments.
  [WS_METHODS.fideSuggestionsSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.fideSuggestionsSubscribeSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.fideSuggestionsSubmit]: AuthOrchestrationOperateScope,
  [WS_METHODS.fideSuggestionsResolve]: AuthOrchestrationOperateScope,
} as const;

/**
 * Scopes for `fide.*` calls that need more than the method's entry in
 * `FIDE_RPC_REQUIRED_SCOPES`; undefined for every other method.
 */
export const fideRequiredScopes = (
  method: string,
  payload: unknown,
): ReadonlyArray<AuthEnvironmentScope> | undefined => {
  if (
    method === WS_METHODS.fidePluginViewAccess ||
    method === WS_METHODS.fidePluginOpenView ||
    method === WS_METHODS.fidePluginWatchView ||
    method === WS_METHODS.fidePluginViewCall
  ) {
    return [
      AuthSettingsWriteScope,
      AuthProvidersManageScope,
      AuthOrchestrationReadScope,
      AuthFilesystemReadScope,
    ];
  }
  if (method === WS_METHODS.fidePluginGrantEditAccess) {
    return [AuthSettingsWriteScope, AuthOrchestrationOperateScope, AuthFilesystemWriteScope];
  }
  if (
    method === WS_METHODS.fideT3ImportAvailable ||
    method === WS_METHODS.fideT3ImportScan ||
    method === WS_METHODS.fideT3ImportCounts ||
    method === WS_METHODS.fideT3ImportListThreads ||
    method === WS_METHODS.fideT3ImportRun
  ) {
    const scopes: AuthEnvironmentScope[] = [
      AuthAccessWriteScope,
      AuthFilesystemReadScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ];
    if (
      method === WS_METHODS.fideT3ImportRun &&
      typeof payload === "object" &&
      payload !== null &&
      "settings" in payload &&
      payload.settings !== undefined
    )
      return [...scopes, AuthSettingsWriteScope, AuthProvidersManageScope];
    return scopes;
  }
  if (method === WS_METHODS.fidePluginsMoveNativeMcpToFide) {
    const copy =
      typeof payload === "object" &&
      payload !== null &&
      "removeFromProvider" in payload &&
      payload.removeFromProvider === false;
    return copy
      ? [AuthSettingsWriteScope, AuthProvidersManageScope]
      : [AuthSettingsWriteScope, AuthProvidersManageScope, AuthFilesystemWriteScope];
  }
  if (
    method === WS_METHODS.fideEnvironmentApiKeyCreate ||
    method === WS_METHODS.fideEnvironmentApiKeyUpdate
  ) {
    const access =
      typeof payload === "object" &&
      payload !== null &&
      "accessLevel" in payload &&
      isMcpClientAccess(payload.accessLevel)
        ? payload.accessLevel
        : "full-access";
    return [AuthAccessWriteScope, ...mcpClientScopes(access)];
  }
  return undefined;
};
