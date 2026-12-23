import * as Schema from "effect/Schema";

const JsonRecord = Schema.Record(Schema.String, Schema.Unknown);

export const GatewayAccountScope = Schema.Literals(["app", "user"]);
export type GatewayAccountScope = typeof GatewayAccountScope.Type;

// The gateway's `GroupAudience` and `GroupInput` limits, checked here so drift fails loudly.
const GROUP_NAME_MAX_LENGTH = 80;
const GROUP_DESCRIPTION_MAX_LENGTH = 240;
const GROUP_MEMBER_MAX_COUNT = 10000;
export const AUDIENCE_GROUP_MAX_COUNT = 1000;

const GatewayGroupAudience = Schema.Struct({
  kind: Schema.Literal("groups"),
  groups: Schema.Array(Schema.NonEmptyString).check(
    Schema.isMaxLength(AUDIENCE_GROUP_MAX_COUNT),
    Schema.isUnique(),
  ),
});

const GatewayGroupMemberId = Schema.NonEmptyString;

const GatewayGroupInput = Schema.Struct({
  name: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(GROUP_NAME_MAX_LENGTH),
    Schema.isTrimmed(),
  ),
  description: Schema.String.check(Schema.isMaxLength(GROUP_DESCRIPTION_MAX_LENGTH)),
  memberIds: Schema.Array(GatewayGroupMemberId).check(
    Schema.isMaxLength(GROUP_MEMBER_MAX_COUNT),
    Schema.isUnique(),
  ),
});

export const GatewayGroup = Schema.Struct({
  id: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  ...GatewayGroupInput.fields,
});
export type GatewayGroup = typeof GatewayGroup.Type;

export const GatewayGroupMember = Schema.Struct({
  id: GatewayGroupMemberId,
  userId: Schema.NonEmptyString,
  name: Schema.String,
  email: Schema.String,
  image: Schema.NullOr(Schema.String),
});
export type GatewayGroupMember = typeof GatewayGroupMember.Type;

export const GatewayGroupsView = Schema.Struct({
  groups: Schema.Array(GatewayGroup),
  members: Schema.Array(GatewayGroupMember),
  canManage: Schema.Boolean,
});
export type GatewayGroupsView = typeof GatewayGroupsView.Type;

export const GatewayAppAudience = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("private") }),
  Schema.Struct({ kind: Schema.Literal("everyone") }),
  GatewayGroupAudience,
]);
export type GatewayAppAudience = typeof GatewayAppAudience.Type;

export const GatewayAppAccess = Schema.Struct({
  app: Schema.NonEmptyString,
  creator: Schema.NullOr(Schema.NonEmptyString),
  audience: GatewayAppAudience,
  revision: Schema.NonEmptyString,
  canManage: Schema.Boolean,
  canUse: Schema.Boolean,
});
export type GatewayAppAccess = typeof GatewayAppAccess.Type;

export const GatewayProviderAuthMethod = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("secrets"),
    label: Schema.String,
    guide: Schema.optionalKey(Schema.String),
    fields: JsonRecord,
  }),
  Schema.Struct({
    type: Schema.Literal("oauth2"),
    label: Schema.optionalKey(Schema.String),
    grant: Schema.optionalKey(Schema.Literals(["authorization_code", "client_credentials"])),
    clientGuide: Schema.optionalKey(Schema.String),
  }),
]);
export type GatewayProviderAuthMethod = typeof GatewayProviderAuthMethod.Type;

export const GatewayProviderDefinition = Schema.Struct({
  name: Schema.NonEmptyString,
  auth: Schema.Record(Schema.NonEmptyString, GatewayProviderAuthMethod),
  hosts: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type GatewayProviderDefinition = typeof GatewayProviderDefinition.Type;

export const GatewayProvider = Schema.Struct({
  id: Schema.NonEmptyString,
  definition: GatewayProviderDefinition,
});
export type GatewayProvider = typeof GatewayProvider.Type;

const GatewayAccountRequirement = Schema.Struct({
  scope: Schema.optionalKey(GatewayAccountScope),
  provider: Schema.NonEmptyString,
  definition: GatewayProviderDefinition,
  cardinality: Schema.Literals(["one", "many"]),
  health: Schema.optionalKey(Schema.Literal(true)),
});

export const GatewayAppIcon = Schema.Struct({
  src: Schema.NonEmptyString,
  mimeType: Schema.optionalKey(Schema.String),
  theme: Schema.optionalKey(Schema.Literals(["light", "dark"])),
});
export type GatewayAppIcon = typeof GatewayAppIcon.Type;

const GatewayAppRequirements = Schema.Struct({
  accounts: Schema.Record(Schema.NonEmptyString, GatewayAccountRequirement),
  icons: Schema.optionalKey(Schema.Array(GatewayAppIcon)),
});

const GatewayDeclaredAccount = Schema.Struct({
  name: Schema.NonEmptyString,
  scope: GatewayAccountScope,
  provider: Schema.NonEmptyString,
  definition: GatewayProviderDefinition,
  profile: Schema.Boolean,
});

const GatewayDeclaredAccounts = Schema.Struct({
  declared: Schema.Array(GatewayDeclaredAccount),
  url: Schema.NullOr(Schema.String),
});

const GatewayAppCopyOrigin = Schema.Struct({
  reference: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  commit: Schema.NullOr(Schema.String),
});

export const GatewayApp = Schema.Struct({
  id: Schema.NonEmptyString,
  slug: Schema.NonEmptyString,
  code: Schema.NonEmptyString,
  repository: Schema.NullOr(Schema.NonEmptyString),
  owner: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  activeVersion: Schema.NullOr(Schema.NonEmptyString),
  copiedFrom: Schema.NullOr(GatewayAppCopyOrigin),
  requirements: GatewayAppRequirements,
  accounts: Schema.optionalKey(GatewayDeclaredAccounts),
  hostDeployment: Schema.optionalKey(Schema.String),
  createdAt: Schema.NonEmptyString,
});
export type GatewayApp = typeof GatewayApp.Type;

export const GatewayActivatedApp = Schema.Struct({
  ...GatewayApp.fields,
  warnings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});
export type GatewayActivatedApp = typeof GatewayActivatedApp.Type;

export const GatewayAccount = Schema.Struct({
  id: Schema.NonEmptyString,
  provider: Schema.NonEmptyString,
  method: Schema.NonEmptyString,
  label: Schema.String,
  description: Schema.NullOr(Schema.String),
  owner: Schema.NonEmptyString,
  createdAt: Schema.NonEmptyString,
});
export type GatewayAccount = typeof GatewayAccount.Type;

const GatewayAccountCheckStatus = Schema.Literals([
  "healthy",
  "credentials_rejected",
  "forbidden",
  "upstream_unavailable",
  "check_failed",
]);

const GatewayAccountInfo = Schema.Struct({
  externalId: Schema.optionalKey(Schema.NonEmptyString),
  displayName: Schema.optionalKey(Schema.NonEmptyString),
  username: Schema.optionalKey(Schema.NonEmptyString),
  email: Schema.optionalKey(Schema.NonEmptyString),
  avatarUrl: Schema.optionalKey(Schema.NonEmptyString),
  profileUrl: Schema.optionalKey(Schema.NonEmptyString),
});

const GatewayAccountAppHealth = Schema.Struct({
  app: Schema.NonEmptyString,
  checkable: Schema.Boolean,
  check: Schema.NullOr(
    Schema.Struct({
      status: GatewayAccountCheckStatus,
      checkedAt: Schema.NonEmptyString,
      current: Schema.Boolean,
      message: Schema.optionalKey(Schema.String),
    }),
  ),
});

export const GatewayAccountHealth = Schema.Struct({
  account: Schema.NonEmptyString,
  info: Schema.NullOr(GatewayAccountInfo),
  infoCheckedAt: Schema.NullOr(Schema.NonEmptyString),
  apps: Schema.Array(GatewayAccountAppHealth),
});
export type GatewayAccountHealth = typeof GatewayAccountHealth.Type;

const GatewayAppLinkSummary = Schema.Struct({
  requirement: Schema.String,
  account: Schema.NonEmptyString,
  provider: Schema.NonEmptyString,
  label: Schema.String,
});

export const GatewayResourceApp = Schema.Struct({
  app: GatewayApp,
  access: GatewayAppAccess,
  linkedAccounts: Schema.Array(Schema.NonEmptyString),
  appLinks: Schema.Array(GatewayAppLinkSummary),
});
export type GatewayResourceApp = typeof GatewayResourceApp.Type;

export const GatewayResourceAccount = Schema.Struct({
  account: GatewayAccount,
  provider: GatewayProvider,
  health: Schema.optionalKey(GatewayAccountHealth),
});
export type GatewayResourceAccount = typeof GatewayResourceAccount.Type;

export const GatewayResourceDirectory = Schema.Struct({
  pendingApp: Schema.Boolean,
  apps: Schema.Array(GatewayResourceApp),
  accounts: Schema.Array(GatewayResourceAccount),
});
export type GatewayResourceDirectory = typeof GatewayResourceDirectory.Type;

const GatewayCatalogAuth = Schema.Struct({
  method: Schema.NonEmptyString,
  kind: Schema.Literals(["secrets", "oauth2"]),
  label: Schema.optionalKey(Schema.String),
});

export const GatewayCatalogEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  package: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  auth: Schema.Array(GatewayCatalogAuth),
  category: Schema.optionalKey(Schema.String),
  icons: Schema.Array(GatewayAppIcon),
});
export type GatewayCatalogEntry = typeof GatewayCatalogEntry.Type;

export const GatewayAccountDetail = Schema.Struct({
  account: GatewayAccount,
  provider: GatewayProvider,
  apps: Schema.Array(GatewayApp),
  health: GatewayAccountHealth,
  revocation: Schema.Literals(["automatic", "manual"]),
  canManage: Schema.Boolean,
});
export type GatewayAccountDetail = typeof GatewayAccountDetail.Type;

export const GatewayLinkedAccountSignIn = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("saved"),
    reconnectAt: Schema.NullOr(Schema.NonEmptyString),
  }),
  Schema.Struct({ state: Schema.Literals(["reconnect", "unavailable"]) }),
]);
export type GatewayLinkedAccountSignIn = typeof GatewayLinkedAccountSignIn.Type;

export const GatewayAppAccountLink = Schema.Struct({
  requirement: Schema.NonEmptyString,
  account: GatewayAccount,
  createdAt: Schema.NonEmptyString,
  signIn: GatewayLinkedAccountSignIn,
  health: Schema.optionalKey(GatewayAccountHealth),
  check: Schema.optionalKey(
    Schema.Struct({ kind: Schema.String, message: Schema.NullOr(Schema.String) }),
  ),
});
export type GatewayAppAccountLink = typeof GatewayAppAccountLink.Type;

const GatewayRequirementAccount = Schema.Struct({
  account: GatewayAccount,
  linked: Schema.Boolean,
});

export const GatewayAppAccountRequirement = Schema.Struct({
  requirement: Schema.NonEmptyString,
  scope: GatewayAccountScope,
  provider: Schema.NonEmptyString,
  cardinality: Schema.Literals(["one", "many"]),
  accounts: Schema.Array(GatewayRequirementAccount),
});
export type GatewayAppAccountRequirement = typeof GatewayAppAccountRequirement.Type;

const GatewayAccountCheckWarning = Schema.Struct({
  kind: Schema.Literals(["rate_limited", "unavailable", "rejected", "unverified"]),
  message: Schema.String,
});

const GatewayAccountConnectionState = Schema.Union([
  Schema.Struct({
    status: Schema.Literals(["pending", "expired"]),
    failure: Schema.optionalKey(
      Schema.Struct({
        at: Schema.NonEmptyString,
        error: Schema.Unknown,
      }),
    ),
  }),
  Schema.Struct({ status: Schema.Literal("cancelled") }),
  Schema.Struct({
    status: Schema.Literal("completed"),
    account: GatewayAccount,
    check: Schema.optionalKey(GatewayAccountCheckWarning),
  }),
]);

const GatewayAccountConnectionDestination = Schema.Struct({
  app: Schema.NonEmptyString,
  requirement: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  format: Schema.optionalKey(Schema.Literal("new")),
});

export const GatewayBrowserAccountConnection = Schema.Struct({
  id: Schema.NonEmptyString,
  owner: Schema.NonEmptyString,
  provider: GatewayProvider,
  reconnectAccount: Schema.NullOr(GatewayAccount),
  target: GatewayAccountConnectionDestination,
  createdAt: Schema.NonEmptyString,
  expiresAt: Schema.NonEmptyString,
  state: GatewayAccountConnectionState,
  url: Schema.NonEmptyString,
  redirectUri: Schema.NonEmptyString,
});
export type GatewayBrowserAccountConnection = typeof GatewayBrowserAccountConnection.Type;

export const GatewayHostedAccountConnection = Schema.Struct({
  ...GatewayBrowserAccountConnection.fields,
  checkable: Schema.Boolean,
});
export type GatewayHostedAccountConnection = typeof GatewayHostedAccountConnection.Type;

export const GatewayOAuthStartResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("redirect"),
    authorizationUrl: Schema.NonEmptyString,
    expiresAt: Schema.NonEmptyString,
    redirectUri: Schema.NonEmptyString,
    ownClientUnavailable: Schema.optionalKey(
      Schema.Literals(["registration_refused", "limit_reached"]),
    ),
  }),
  Schema.Struct({
    status: Schema.Literal("completed"),
    account: GatewayAccount,
  }),
]);
export type GatewayOAuthStartResult = typeof GatewayOAuthStartResult.Type;

export const GatewayToolSummary = Schema.Struct({
  app: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  router: Schema.optionalKey(Schema.NonEmptyString),
  tags: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  readOnly: Schema.optionalKey(Schema.Boolean),
  annotations: Schema.optionalKey(
    Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      readOnlyHint: Schema.optionalKey(Schema.Boolean),
      destructiveHint: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  kindConfirmed: Schema.optionalKey(Schema.Boolean),
  title: Schema.optionalKey(Schema.String),
});
export type GatewayToolSummary = typeof GatewayToolSummary.Type;

const toolAccounts = Schema.Record(Schema.NonEmptyString, Schema.Array(Schema.NonEmptyString));
export const GatewayToolIndex = Schema.Struct({
  accounts: Schema.Struct({ app: toolAccounts, user: Schema.optionalKey(toolAccounts) }),
  version: Schema.NonEmptyString,
  items: Schema.Array(GatewayToolSummary),
  routers: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      title: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type GatewayToolIndex = typeof GatewayToolIndex.Type;

export const GatewayToolMode = Schema.Literals(["optimized", "per-app", "all-tools", "legacy"]);
export type GatewayToolMode = typeof GatewayToolMode.Type;

export const GatewayToolScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("readOnly") }),
  Schema.Struct({ kind: Schema.Literal("selected"), names: Schema.Array(Schema.NonEmptyString) }),
]);
export type GatewayToolScope = typeof GatewayToolScope.Type;

export const GatewayEventScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("selected"), names: Schema.Array(Schema.NonEmptyString) }),
]);
export type GatewayEventScope = typeof GatewayEventScope.Type;

export const GatewayRunTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("app") }),
  Schema.Struct({ kind: Schema.Literal("account"), id: Schema.NonEmptyString }),
]);
export type GatewayRunTarget = typeof GatewayRunTarget.Type;

export const GatewayConnectionApp = Schema.Struct({
  app: Schema.NonEmptyString,
  runsAs: Schema.NonEmptyArray(GatewayRunTarget),
  tools: GatewayToolScope,
  events: Schema.optionalKey(GatewayEventScope),
});
export type GatewayConnectionApp = typeof GatewayConnectionApp.Type;

const GatewayConnectionPolicy = Schema.Struct({
  apps: Schema.Array(GatewayConnectionApp),
});

export const GatewayMcpConnection = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  policy: GatewayConnectionPolicy,
  toolMode: Schema.optionalKey(GatewayToolMode),
  createdAt: Schema.NonEmptyString,
  updatedAt: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
});
export type GatewayMcpConnection = typeof GatewayMcpConnection.Type;

export interface GatewayMcpConnectionInput {
  readonly id: string;
  readonly name: string;
  readonly apps: readonly GatewayConnectionApp[];
  readonly toolMode?: GatewayToolMode;
}

export interface GatewayMcpConnectionUpdateInput {
  readonly name: string;
  readonly apps: readonly GatewayConnectionApp[];
  readonly toolMode?: GatewayToolMode;
}

// The gateway calls these "connected agents": one OAuth grant per MCP client sign-in.
export const GatewayConnectedClientAccess = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("tools"), apps: Schema.Number }),
  Schema.Struct({
    kind: Schema.Literal("connection"),
    connection: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("api") }),
  Schema.Struct({ kind: Schema.Literal("desktop") }),
]);
export type GatewayConnectedClientAccess = typeof GatewayConnectedClientAccess.Type;

export const GatewayConnectedClient = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NullOr(Schema.String),
  icon: Schema.NullOr(Schema.String),
  connectedAt: Schema.NonEmptyString,
  lastActiveAt: Schema.NullOr(Schema.NonEmptyString),
  access: GatewayConnectedClientAccess,
  environment: Schema.optionalKey(
    Schema.Struct({ id: Schema.NonEmptyString, label: Schema.NonEmptyString }),
  ),
  mode: Schema.optionalKey(Schema.Literals(["model", "native", "browser", "automatic"])),
  toolMode: Schema.optionalKey(GatewayToolMode),
});
export type GatewayConnectedClient = typeof GatewayConnectedClient.Type;

export const GatewayRemovedApp = Schema.Struct({ app: Schema.NonEmptyString });
export const GatewayDisconnectedAccount = Schema.Struct({ account: Schema.NonEmptyString });
export const GatewayUnlinkedAccount = Schema.Struct({
  requirement: Schema.NonEmptyString,
  account: Schema.NonEmptyString,
});
