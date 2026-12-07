import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthRelayConfigureScope,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  editableSessionScopes,
  sessionScopesChanged,
  ungrantableSessionScopes,
} from "./fideSessionScopes";

describe("editableSessionScopes", () => {
  it("keeps the session's scopes the caller can grant", () => {
    const session = [AuthOrchestrationReadScope, AuthTerminalOperateScope];
    const delegatable = [AuthOrchestrationReadScope, AuthFilesystemReadScope];

    expect(editableSessionScopes(session, delegatable)).toEqual([AuthOrchestrationReadScope]);
    expect(ungrantableSessionScopes(session, delegatable)).toEqual([AuthTerminalOperateScope]);
  });

  it("drops legacy scopes that cannot be granted, without reporting them as lost", () => {
    const session = ["review:write" as AuthEnvironmentScope, AuthOrchestrationReadScope];

    expect(editableSessionScopes(session, session)).toEqual([AuthOrchestrationReadScope]);
    expect(ungrantableSessionScopes(session, [])).toEqual([AuthOrchestrationReadScope]);
  });
});

describe("sessionScopesChanged", () => {
  it("ignores order and compares sets", () => {
    expect(
      sessionScopesChanged(
        [AuthOrchestrationReadScope, AuthFilesystemReadScope],
        [AuthFilesystemReadScope, AuthOrchestrationReadScope],
      ),
    ).toBe(false);
    expect(
      sessionScopesChanged(
        [AuthOrchestrationReadScope],
        [AuthOrchestrationReadScope, AuthRelayConfigureScope],
      ),
    ).toBe(true);
    expect(
      sessionScopesChanged(
        [AuthOrchestrationReadScope, AuthFilesystemReadScope],
        [AuthOrchestrationReadScope],
      ),
    ).toBe(true);
  });
});
