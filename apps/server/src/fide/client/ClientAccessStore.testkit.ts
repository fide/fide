import {
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  type FideCreateEnvironmentApiKeyInput,
} from "@t3tools/contracts";

/** An enabled key for every protocol, scoped to the whole environment, that tests narrow as needed. */
export const makeKeyInput = (
  overrides: Partial<FideCreateEnvironmentApiKeyInput> & { readonly name: string },
): FideCreateEnvironmentApiKeyInput => ({
  enabled: true,
  scope: { kind: "environment" },
  threadVisibility: "own-threads",
  accessLevel: "auto",
  protocols: ["mcp", "sdk", "a2a"],
  turnLimitSeconds: FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  allowedOrigins: [],
  ...overrides,
});
