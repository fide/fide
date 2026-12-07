import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type FideBuiltinToolGroupInfo,
  type FideBuiltinToolsPolicyResult,
  type FideBuiltinToolsSetPolicyInput,
  type ProjectId,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useContext, useId, useState, type ReactNode } from "react";

import { ManagedControl } from "~/components/ManagedPolicy";
import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { useManagedPolicy } from "~/state/managedPolicy";
import type { EnvironmentPresentation } from "~/state/environments";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  builtinToolsPolicy,
  isUnsupportedBuiltinToolsRpc,
  setBuiltinToolsPolicyCommand,
} from "./builtinToolsCommands";
import {
  buildCapabilityPatch,
  buildCapabilityResetPatch,
  buildGroupResetPatch,
  buildGroupTogglePatch,
  isGroupLockedByRestriction,
  resolveCapability,
  resolveGroupEnabled,
  resolveRestrictToProject,
  shouldShowBuiltInTools,
  type BuiltInCapabilityKey,
} from "./builtinToolsSection.logic";

const CAPABILITY_ROWS: ReadonlyArray<{
  readonly key: BuiltInCapabilityKey;
  readonly title: string;
  readonly description: string;
}> = [
  {
    key: "enableAgentBrowserAccess",
    title: "Browser preview",
    description: "Let agents open and control the shared browser preview.",
  },
  {
    key: "enableAgentDeviceAccess",
    title: "Devices",
    description: "Let agents open and drive simulators, emulators, and connected devices.",
  },
];

/**
 * Settings → Tools and the thread's Tools tab both mount this for one environment. A project
 * overrides the environment's defaults; without one, the section edits the defaults themselves.
 * Stock T3 Code servers and older Fide servers have no built-in tool policy, so it renders nothing.
 */
export function BuiltInToolsSection({
  environment,
  projectId,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
}) {
  if (!shouldShowBuiltInTools(environment)) return null;
  return <BuiltInToolsLoader environment={environment} projectId={projectId} />;
}

function BuiltInToolsLoader({
  environment,
  projectId,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
}) {
  const messages = useMessages();
  const result = useAtomValue(
    builtinToolsPolicy({ environmentId: environment.environmentId, input: {} }),
  );
  if (AsyncResult.isFailure(result)) {
    if (isUnsupportedBuiltinToolsRpc(result.cause)) {
      return (
        <SettingsSection title="Built-in tools">
          <SettingsRow
            title="Built-in tools unavailable"
            description={`Update Fide on ${environment.label} to configure built-in tools.`}
          />
        </SettingsSection>
      );
    }
    return (
      <SettingsSection title="Built-in tools">
        <SettingsRow
          title="Built-in tools unavailable"
          description={formatEnvironmentQueryError(result.cause, messages)}
        />
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(result)) {
    return (
      <SettingsSection title="Built-in tools">
        <SettingsRow title="Loading built-in tools…" />
      </SettingsSection>
    );
  }
  return <BuiltInToolsRows environment={environment} projectId={projectId} policy={result.value} />;
}

function BuiltInToolsRows({
  environment,
  projectId,
  policy,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
  readonly policy: FideBuiltinToolsPolicyResult;
}) {
  const environmentId = environment.environmentId;
  const registry = useContext(RegistryContext);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const managedPolicy = useManagedPolicy(environmentId);
  const setPolicy = useAtomCommand(setBuiltinToolsPolicyCommand, {
    label: "update built-in tools",
  });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "update built-in tools",
  });
  // One save at a time: each patch is built from the settings shown, so a second click before
  // the first save returns would undo it.
  const [busy, setBusy] = useState(false);
  const isProject = projectId !== null;
  const settings = environment.serverConfig?.settings;
  const { config, groups } = policy;
  const restrict = resolveRestrictToProject(config, projectId);

  const savePolicy = async (patch: FideBuiltinToolsSetPolicyInput["patch"]) => {
    setBusy(true);
    const outcome = await setPolicy({
      environmentId,
      input: { ...(projectId === null ? {} : { projectId }), patch },
    });
    if (outcome._tag === "Success") {
      registry.refresh(builtinToolsPolicy({ environmentId, input: {} }));
    }
    setBusy(false);
  };
  const saveSettings = async (patch: ServerSettingsPatch) => {
    setBusy(true);
    await updateSettings({ environmentId, input: { patch } });
    setBusy(false);
  };
  const disabled = !canWrite || busy;

  return (
    <SettingsSection title="Built-in tools">
      <SettingsRow
        title={isProject ? "Restrict to this project" : "Restrict projects by default"}
        description={
          isProject
            ? "Prevent agents in this project from reading or messaging threads in other projects, or running environment-wide tools."
            : "Default for projects on this environment. Individual projects can override this."
        }
        resetAction={
          isProject && restrict.isOverridden ? (
            <SettingResetButton
              ariaLabel="Reset restriction to the environment default"
              tooltip="Use the environment default"
              disabled={disabled}
              onClick={() => void savePolicy({ restrictToProject: null })}
            />
          ) : null
        }
        control={
          <Switch
            aria-label={isProject ? "Restrict to this project" : "Restrict projects by default"}
            checked={restrict.value}
            disabled={disabled}
            onCheckedChange={(next) => void savePolicy({ restrictToProject: next })}
          />
        }
      />
      {settings === undefined
        ? null
        : CAPABILITY_ROWS.map(({ key, title, description }) => {
            const capability = resolveCapability(settings, projectId, key);
            return (
              <SettingsRow
                key={key}
                title={title}
                description={
                  isProject
                    ? `${description} Applies when an agent session next starts.`
                    : `${description} Projects can override this.`
                }
                resetAction={
                  isProject && capability.isOverridden ? (
                    <SettingResetButton
                      ariaLabel={`Reset ${title} to the environment default`}
                      tooltip="Use the environment default"
                      disabled={disabled}
                      onClick={() =>
                        void saveSettings(buildCapabilityResetPatch(settings, projectId, key))
                      }
                    />
                  ) : null
                }
                control={
                  <ManagedControl
                    reason={
                      !isProject && isManagedSettingPath(managedPolicy, key)
                        ? `Managed by ${managedPolicy?.organization}.`
                        : undefined
                    }
                  >
                    <Switch
                      aria-label={title}
                      checked={capability.enabled}
                      disabled={disabled}
                      onCheckedChange={(next) =>
                        void saveSettings(buildCapabilityPatch(settings, projectId, key, next))
                      }
                    />
                  </ManagedControl>
                }
              />
            );
          })}
      {groups.map((group) => {
        const resolved = resolveGroupEnabled(config, projectId, group.id);
        // Environment defaults stay editable: a project can still turn its own restriction off.
        const locked = isProject && isGroupLockedByRestriction(group, restrict.value);
        return (
          <SettingsRow
            key={group.id}
            title={group.label}
            description={group.description}
            status={locked ? "Disabled while restricted to this project." : undefined}
            resetAction={
              isProject && resolved.isOverridden ? (
                <SettingResetButton
                  ariaLabel={`Reset ${group.label} to the environment default`}
                  tooltip="Use the environment default"
                  disabled={disabled}
                  onClick={() => void savePolicy(buildGroupResetPatch(config, projectId, group.id))}
                />
              ) : null
            }
            control={
              <Switch
                aria-label={group.label}
                checked={resolved.enabled && !locked}
                disabled={disabled || locked}
                onCheckedChange={(next) =>
                  void savePolicy(buildGroupTogglePatch(config, projectId, group.id, next))
                }
              />
            }
          >
            <GroupToolNames group={group} />
          </SettingsRow>
        );
      })}
      <FooterNote>
        Disabled tool calls are refused immediately. Some agents may still list a tool until their
        session restarts.
      </FooterNote>
    </SettingsSection>
  );
}

function FooterNote({ children }: { readonly children: ReactNode }) {
  return <p className="px-3 py-3 text-xs text-muted-foreground sm:px-4">{children}</p>;
}

/** A read-only list of the `fide_*` names an agent sees for this group. */
function GroupToolNames({ group }: { readonly group: FideBuiltinToolGroupInfo }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <div className="pb-2">
      <Button
        size="xs"
        variant="ghost-muted"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 transition-transform", open && "rotate-90")}
        />
        {group.tools.length} {group.tools.length === 1 ? "tool" : "tools"}
      </Button>
      {open ? (
        <ul id={listId} className="flex flex-wrap gap-1.5 pt-2">
          {group.tools.map((name) => (
            <li key={name}>
              <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                {name}
              </code>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
