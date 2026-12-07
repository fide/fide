import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type AuthGrantScope,
} from "@t3tools/contracts";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import { describe, expect, it } from "vite-plus/test";

import {
  getActivePairingScopePreset,
  getPairingScopePresets,
  groupPairingScopeOptions,
} from "./FidePairingScopePicker";

const ALL_SCOPES = AUTH_SCOPE_OPTIONS.map((option) => option.scope);

describe("groupPairingScopeOptions", () => {
  it("assigns every known AUTH_SCOPE_OPTIONS entry to Read, Write & operate, or Administration", () => {
    const groups = groupPairingScopeOptions(ALL_SCOPES);

    expect(groups.map((group) => group.id)).toEqual(["read", "write", "admin"]);
    expect(groups.map((group) => group.items.length)).toEqual([6, 5, 6]);
    expect(groups.flatMap((group) => group.items.map((item) => item.option.scope)).sort()).toEqual(
      [...ALL_SCOPES].sort(),
    );
  });

  it("places each scope in the expected risk group", () => {
    const groups = Object.fromEntries(
      groupPairingScopeOptions(ALL_SCOPES).map((group) => [
        group.id,
        group.items.map((item) => item.option.scope),
      ]),
    );

    expect(groups.read).toEqual([
      AuthOrchestrationReadScope,
      AuthFilesystemReadScope,
      AuthTerminalReadScope,
      AuthDiagnosticsReadScope,
      AuthAccessReadScope,
      AuthRelayReadScope,
    ]);
    expect(groups.write).toEqual([
      AuthOrchestrationOperateScope,
      AuthFilesystemWriteScope,
      AuthTerminalOperateScope,
      AuthSourceControlWriteScope,
      AuthPreviewOperateScope,
    ]);
    expect(groups.admin).toEqual([
      AuthSettingsWriteScope,
      AuthProvidersManageScope,
      AuthEnvironmentMaintainScope,
      AuthAccessWriteScope,
      AuthRelayWriteScope,
      AuthRelayConfigureScope,
    ]);
  });

  it("keeps non-delegatable scopes visible and marks them delegatable: false", () => {
    const groups = groupPairingScopeOptions(AuthStandardClientScopes);
    const adminGroup = groups.find((group) => group.id === "admin");
    const relayAdmin = adminGroup?.items.find(
      (item) => item.option.scope === AuthRelayConfigureScope,
    );
    const manageAccess = adminGroup?.items.find(
      (item) => item.option.scope === AuthAccessWriteScope,
    );

    expect(relayAdmin?.delegatable).toBe(false);
    expect(manageAccess?.delegatable).toBe(true);
  });

  it("surfaces unknown future upstream scopes in an Other group instead of dropping them", () => {
    const futureScope = "future:scope" as AuthGrantScope;
    const groups = groupPairingScopeOptions(
      [AuthOrchestrationReadScope],
      [
        ...AUTH_SCOPE_OPTIONS,
        { scope: futureScope, title: "Future scope", description: "Added upstream." },
      ],
    );

    expect(groups.map((group) => group.id)).toEqual(["read", "write", "admin", "other"]);
    expect(groups[3]?.items).toEqual([
      expect.objectContaining({
        option: expect.objectContaining({ scope: futureScope }),
        delegatable: false,
      }),
    ]);
  });
});

describe("pairing scope presets", () => {
  it("disables Full access when the current session lacks Configure relay (admin)", () => {
    const presets = getPairingScopePresets(AuthStandardClientScopes);
    expect(presets.canGrantFull).toBe(false);
    expect(getActivePairingScopePreset(AuthStandardClientScopes, AuthStandardClientScopes)).toBe(
      "standard",
    );
  });

  it("distinguishes Read only, Standard, Full access, and Custom when all scopes are delegatable", () => {
    const presets = getPairingScopePresets(ALL_SCOPES);
    expect(presets.canGrantFull).toBe(true);
    expect(getActivePairingScopePreset(presets.readOnly, ALL_SCOPES)).toBe("read-only");
    expect(getActivePairingScopePreset(presets.standard, ALL_SCOPES)).toBe("standard");
    expect(getActivePairingScopePreset(presets.full, ALL_SCOPES)).toBe("full");
    expect(
      getActivePairingScopePreset(
        [AuthOrchestrationReadScope, AuthFilesystemWriteScope],
        ALL_SCOPES,
      ),
    ).toBe("custom");
  });
});
