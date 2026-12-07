import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  type AuthEnvironmentScope,
  type AuthGrantScope,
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
} from "@t3tools/contracts";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";

import { Checkbox } from "../components/ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { cn } from "../lib/utils";

export type PairingScopeOption = (typeof AUTH_SCOPE_OPTIONS)[number];

export interface PairingScopeGroupItem {
  readonly option: PairingScopeOption;
  readonly delegatable: boolean;
}

export interface PairingScopeGroup {
  readonly id: "read" | "write" | "admin" | "other";
  readonly label: string;
  readonly items: ReadonlyArray<PairingScopeGroupItem>;
}

export type PairingScopePresetId = "read-only" | "standard" | "full" | "custom";

const READ_ONLY_PRESET_SCOPES: ReadonlyArray<AuthGrantScope> = [
  AuthOrchestrationReadScope,
  AuthFilesystemReadScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
];

const GROUP_SPECS: ReadonlyArray<{
  readonly id: Exclude<PairingScopeGroup["id"], "other">;
  readonly label: string;
  readonly scopes: ReadonlyArray<AuthGrantScope>;
}> = [
  {
    id: "read",
    label: "Read",
    scopes: [
      AuthOrchestrationReadScope,
      AuthFilesystemReadScope,
      AuthTerminalReadScope,
      AuthDiagnosticsReadScope,
      AuthAccessReadScope,
      AuthRelayReadScope,
    ],
  },
  {
    id: "write",
    label: "Write & operate",
    scopes: [
      AuthOrchestrationOperateScope,
      AuthFilesystemWriteScope,
      AuthTerminalOperateScope,
      AuthSourceControlWriteScope,
      AuthPreviewOperateScope,
    ],
  },
  {
    id: "admin",
    label: "Administration",
    scopes: [
      AuthSettingsWriteScope,
      AuthProvidersManageScope,
      AuthEnvironmentMaintainScope,
      AuthAccessWriteScope,
      AuthRelayWriteScope,
      AuthRelayConfigureScope,
    ],
  },
];

function sameScopeSet(a: ReadonlyArray<AuthGrantScope>, b: ReadonlyArray<AuthGrantScope>): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  return b.every((scope) => setA.has(scope));
}

export function getPairingScopePresets(
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>,
  allOptions: ReadonlyArray<PairingScopeOption> = AUTH_SCOPE_OPTIONS,
) {
  const delegatableSet = new Set<string>(delegatableScopes);
  const allScopes = allOptions.map((option) => option.scope);
  const readOnly = READ_ONLY_PRESET_SCOPES.filter((scope) => delegatableSet.has(scope));
  const standard = AuthStandardClientScopes.filter((scope) => delegatableSet.has(scope));
  const full = allScopes.filter((scope) => delegatableSet.has(scope));
  const missingForFull = allOptions.filter((option) => !delegatableSet.has(option.scope));
  const canGrantFull = full.length === allScopes.length && allScopes.length > 0;
  return { readOnly, standard, full, missingForFull, canGrantFull };
}

export function getActivePairingScopePreset(
  selectedScopes: ReadonlyArray<AuthGrantScope>,
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>,
  allOptions: ReadonlyArray<PairingScopeOption> = AUTH_SCOPE_OPTIONS,
): PairingScopePresetId {
  const { readOnly, standard, full, canGrantFull } = getPairingScopePresets(
    delegatableScopes,
    allOptions,
  );
  if (canGrantFull && sameScopeSet(selectedScopes, full)) return "full";
  if (standard.length > 0 && sameScopeSet(selectedScopes, standard)) return "standard";
  if (readOnly.length > 0 && sameScopeSet(selectedScopes, readOnly)) return "read-only";
  return "custom";
}

/**
 * Partition all pairing scopes into balanced groups for the Create pairing link dialog.
 * Non-delegatable scopes remain visible (marked delegatable: false) so users can see
 * permissions their current session cannot grant. Any future upstream scope not listed
 * in GROUP_SPECS lands in "Other" so upstream additions stay visible.
 */
export function groupPairingScopeOptions(
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>,
  allOptions: ReadonlyArray<PairingScopeOption> = AUTH_SCOPE_OPTIONS,
): ReadonlyArray<PairingScopeGroup> {
  const delegatableSet = new Set<string>(delegatableScopes);
  const byScope = new Map<AuthGrantScope, PairingScopeOption>();
  for (const option of allOptions) {
    byScope.set(option.scope, option);
  }

  const assigned = new Set<AuthGrantScope>();
  const groups: PairingScopeGroup[] = [];

  for (const spec of GROUP_SPECS) {
    const items: PairingScopeGroupItem[] = [];
    for (const scope of spec.scopes) {
      const option = byScope.get(scope);
      if (option) {
        items.push({ option, delegatable: delegatableSet.has(scope) });
        assigned.add(scope);
      }
    }
    if (items.length > 0) {
      groups.push({ id: spec.id, label: spec.label, items });
    }
  }

  const remaining = allOptions
    .filter((option) => !assigned.has(option.scope))
    .map((option) => ({ option, delegatable: delegatableSet.has(option.scope) }));
  if (remaining.length > 0) {
    groups.push({ id: "other", label: "Other", items: remaining });
  }

  return groups;
}

interface FidePairingScopePresetsProps {
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>;
  selectedScopes: ReadonlyArray<AuthGrantScope>;
  disabled: boolean;
  onSelectScopes: (scopes: ReadonlyArray<AuthGrantScope>) => void;
  resolveMessage: (message: string) => string;
}

export function FidePairingScopePresets({
  delegatableScopes,
  selectedScopes,
  disabled,
  onSelectScopes,
  resolveMessage,
}: FidePairingScopePresetsProps) {
  const presets = getPairingScopePresets(delegatableScopes);
  const activePreset = getActivePairingScopePreset(selectedScopes, delegatableScopes);

  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {activePreset === "custom" ? (
        <span className="px-1 text-2xs font-medium text-muted-foreground">Custom</span>
      ) : null}
      <ToggleGroup
        aria-label="Permission preset"
        disabled={disabled}
        value={activePreset === "custom" ? [] : [activePreset]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "read-only") onSelectScopes(presets.readOnly);
          else if (value === "standard") onSelectScopes(presets.standard);
          else if (value === "full" && presets.canGrantFull) onSelectScopes(presets.full);
        }}
      >
        <Toggle value="read-only" disabled={disabled || presets.readOnly.length === 0}>
          Read only
        </Toggle>
        <Toggle value="standard" disabled={disabled || presets.standard.length === 0}>
          Standard
        </Toggle>
        {presets.canGrantFull ? (
          <Toggle value="full" disabled={disabled}>
            Full access
          </Toggle>
        ) : (
          <Popover>
            <PopoverTrigger
              nativeButton={false}
              render={
                <span
                  tabIndex={0}
                  role="button"
                  aria-disabled="true"
                  className="inline-flex cursor-not-allowed rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                />
              }
            >
              <Toggle value="full" disabled className="pointer-events-none">
                Full access
              </Toggle>
            </PopoverTrigger>
            <PopoverPopup side="bottom" align="end" width="sm" padding="compact">
              <div className="space-y-1.5 text-xs">
                <p className="font-medium text-foreground">Full access unavailable</p>
                <p className="leading-snug text-muted-foreground">
                  Your current session doesn’t have permission to grant:
                </p>
                <ul className="list-disc space-y-0.5 ps-4 text-muted-foreground">
                  {presets.missingForFull.map((option) => (
                    <li key={option.scope}>{resolveMessage(option.title)}</li>
                  ))}
                </ul>
              </div>
            </PopoverPopup>
          </Popover>
        )}
      </ToggleGroup>
    </div>
  );
}

interface FidePairingScopePickerProps {
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>;
  pairingScopes: ReadonlyArray<AuthGrantScope>;
  selectedScopes: ReadonlyArray<AuthGrantScope>;
  disabled: boolean;
  onToggle: (scope: AuthGrantScope, checked: boolean) => void;
  resolveMessage: (message: string) => string;
}

export function FidePairingScopePicker({
  delegatableScopes,
  pairingScopes,
  selectedScopes,
  disabled,
  onToggle,
  resolveMessage,
}: FidePairingScopePickerProps) {
  const groups = groupPairingScopeOptions(delegatableScopes);
  const terminalSelected = selectedScopes.includes(AuthTerminalOperateScope);
  const accessWriteSelected = selectedScopes.includes(AuthAccessWriteScope);
  const relayAdminSelected = selectedScopes.includes(AuthRelayConfigureScope);

  return (
    <div className="space-y-3">
      {groups.map((group) => {
        const selectedCount = group.items.filter(
          ({ option, delegatable }) => delegatable && selectedScopes.includes(option.scope),
        ).length;
        return (
          <div key={group.id} className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <h4 className="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
                {group.label}
              </h4>
              <span className="text-2xs text-muted-foreground/70 tabular-nums">
                {selectedCount} / {group.items.length}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-1 rounded-lg border border-input bg-muted/25 p-1.5 sm:grid-cols-2">
              {group.items.map(({ option: { scope, title, description }, delegatable }) => (
                <label
                  key={scope}
                  className={cn(
                    "flex items-start gap-2.5 rounded-md px-2.5 py-2 transition-colors",
                    delegatable
                      ? "cursor-pointer hover:bg-muted/50"
                      : "cursor-not-allowed opacity-50",
                  )}
                >
                  <Checkbox
                    className="mt-0.5 shrink-0"
                    checked={delegatable && pairingScopes.includes(scope)}
                    disabled={disabled || !delegatable}
                    onCheckedChange={(checked) => {
                      if (!delegatable) return;
                      onToggle(scope, checked === true);
                    }}
                  />
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-foreground">
                      {resolveMessage(title)}
                    </span>
                    <span className="block text-xs leading-snug text-muted-foreground">
                      {resolveMessage(description)}
                    </span>
                    {!delegatable ? (
                      <span className="mt-0.5 block text-xs text-muted-foreground/80">
                        Your current session doesn’t have this permission.
                      </span>
                    ) : null}
                    {delegatable && terminalSelected && scope === AuthTerminalOperateScope ? (
                      <span className="mt-0.5 block text-xs text-warning">
                        Terminal commands can read or change files within the server account’s
                        permissions.
                      </span>
                    ) : null}
                    {delegatable && accessWriteSelected && scope === AuthAccessWriteScope ? (
                      <span className="mt-0.5 block text-xs text-warning">
                        This client can create or revoke access for other devices.
                      </span>
                    ) : null}
                    {delegatable && relayAdminSelected && scope === AuthRelayConfigureScope ? (
                      <span className="mt-0.5 block text-xs text-warning">
                        This client can change who can issue pairing credentials.
                      </span>
                    ) : null}
                  </span>
                </label>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
