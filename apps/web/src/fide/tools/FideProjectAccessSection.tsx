import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope, type ProjectId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useContext, useState } from "react";

import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Switch } from "~/components/ui/switch";
import type { EnvironmentPresentation } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  builtinToolsPolicy,
  isUnsupportedBuiltinToolsRpc,
  setBuiltinToolsPolicyCommand,
} from "./builtinToolsCommands";
import { resolveRestrictToProject, shouldShowBuiltInTools } from "./builtinToolsSection.logic";

interface AccessTarget {
  readonly key: string;
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
}

/**
 * Settings → Environments: "Allow cross-project agent access by default" toggle for a single
 * environment. Renders nothing for non-Fide servers.
 */
export function FideEnvironmentAgentAccessSection({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  if (!shouldShowBuiltInTools(environment)) return null;

  return (
    <SettingsSection title="Agent access">
      <FideProjectAccessRow
        environment={environment}
        projectId={null}
        showEnvironmentLabel={false}
      />
    </SettingsSection>
  );
}

/**
 * Settings → Projects (project scope): "Allow access to other projects" per-project override.
 * Renders nothing when no Fide server is in scope.
 */
export function FideProjectAccessSection() {
  const { scope, connectedEnvironments } = useSettingsScope();
  if (scope.kind !== "project" && scope.kind !== "checkout") return null;

  const byId = new Map(connectedEnvironments.map((env) => [env.environmentId, env]));
  const targets: ReadonlyArray<AccessTarget> = scope.members.flatMap((member) => {
    const environment = byId.get(member.environmentId);
    return environment && shouldShowBuiltInTools(environment)
      ? [{ key: `${member.environmentId}:${member.id}`, environment, projectId: member.id }]
      : [];
  });

  if (targets.length === 0) return null;
  const multiple = targets.length > 1;

  return (
    <SettingsSection title="Agent access">
      {targets.map((target) => (
        <FideProjectAccessRow
          key={target.key}
          environment={target.environment}
          projectId={target.projectId}
          showEnvironmentLabel={multiple}
        />
      ))}
    </SettingsSection>
  );
}

function FideProjectAccessRow({
  environment,
  projectId,
  showEnvironmentLabel,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: ProjectId | null;
  readonly showEnvironmentLabel: boolean;
}) {
  const environmentId = environment.environmentId;
  const registry = useContext(RegistryContext);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const result = useAtomValue(builtinToolsPolicy({ environmentId, input: {} }));
  const setPolicy = useAtomCommand(setBuiltinToolsPolicyCommand, {
    label: "update project access",
  });
  const [busy, setBusy] = useState(false);

  const isProject = projectId !== null;
  const loaded = AsyncResult.isSuccess(result) ? result.value : undefined;
  const unsupported = AsyncResult.isFailure(result) && isUnsupportedBuiltinToolsRpc(result.cause);

  const baseTitle = isProject
    ? "Allow access to other projects"
    : "Allow cross-project agent access by default";
  const title = showEnvironmentLabel ? `${baseTitle} (${environment.label})` : baseTitle;

  if (unsupported) {
    return (
      <SettingsRow
        title={title}
        description={`Update Fide on ${environment.label} to configure cross-project access.`}
      />
    );
  }

  const restrict = loaded
    ? resolveRestrictToProject(loaded.config, projectId)
    : { value: false, isOverridden: false };
  const allowOtherProjects = !restrict.value;
  const disabled = !canWrite || busy || loaded === undefined;

  const save = async (restrictToProject: boolean | null) => {
    setBusy(true);
    const outcome = await setPolicy({
      environmentId,
      input: { ...(projectId === null ? {} : { projectId }), patch: { restrictToProject } },
    });
    if (outcome._tag === "Success") {
      registry.refresh(builtinToolsPolicy({ environmentId, input: {} }));
    }
    setBusy(false);
  };

  return (
    <SettingsRow
      title={title}
      description={
        isProject
          ? "Let agents in this project use Fide tools to view or message threads in other projects. Does not limit shell or file access."
          : "Default for projects on this environment. Individual projects can override this to restrict or allow cross-project Fide tool access. Does not limit shell or file access."
      }
      resetAction={
        isProject && restrict.isOverridden ? (
          <SettingResetButton
            ariaLabel="Reset cross-project access to the environment default"
            tooltip="Use the environment default"
            disabled={disabled}
            onClick={() => void save(null)}
          />
        ) : null
      }
      control={
        <Switch
          aria-label={title}
          checked={allowOtherProjects}
          disabled={disabled}
          onCheckedChange={(allow) => void save(!allow)}
        />
      }
    />
  );
}
