import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthMcpClientAccess,
  AuthOrchestrationOperateScope,
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  keyScopeIncludesProject,
  type EnvironmentId,
  type FideClientListResult,
  type FideClientThreadVisibility,
  type FideCreateEnvironmentApiKeyScope,
  type FideEnvironmentApiKey,
  type FideExternalProtocol,
  type FideProjectA2ACard,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useContext, useState, type FormEvent, type ReactNode } from "react";

import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { WizardFooter } from "~/components/ui/wizard";
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useProjects } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { describeFailure } from "../plugins/pluginScope";
import {
  clientAccessCommandOptions,
  clientAccessList,
  configureA2ACardCommand,
  createEnvironmentApiKeyCommand,
  isUnsupportedClientAccessRpc,
  revokeEnvironmentApiKeyCommand,
} from "./clientCommands";
import {
  A2A_DESCRIPTION_MAX_LENGTH,
  A2A_TITLE_MAX_LENGTH,
  ACCESS_LEVEL_LABELS,
  PROTOCOL_LABELS,
  THREAD_VISIBILITY_LABELS,
  isA2ACardDraftDirty,
  isA2ACardDraftReady,
  isSdkKeySetupReady,
  keyCoversScope,
  keyDraftSettings,
  newKeyDraft,
  selectClientProjects,
  type ClientProjectTarget,
  type KeyDraft,
} from "./clientSettings.logic";
import { A2AEndpointRows, ClientApiEndpointRows, ClientSdkSnippet } from "./FideEndpointRows";
import { FideEnvironmentApiKeyEditDialog } from "./FideExternalAccessSection";
import { KeyModelPicker, useHasProjectDefaultModels } from "./FideKeyModelPicker";

export type ClientPanelSurface = "sdk" | "a2a";

/** A key secret, which the server returns only once, when it is created. */
export interface CreatedKeySecret {
  readonly name: string;
  readonly secret: string;
}

const useReloadList = (environmentId: EnvironmentId) => {
  const registry = useContext(RegistryContext);
  return () => registry.refresh(clientAccessList({ environmentId, input: {} }));
};

const failureText = (outcome: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => describeFailure(squashAtomCommandFailure(outcome));

/**
 * The projects a Client SDK setup covers and the scope of the key that reaches them. Callers without
 * a multi-project choice (A2A, single-project SDK) get the one `target` and a key for just that project.
 */
function resolveClientScope(
  target: ClientProjectTarget,
  targets: ReadonlyArray<ClientProjectTarget> | undefined,
  keyScope: FideCreateEnvironmentApiKeyScope | undefined,
) {
  const effectiveTargets = targets && targets.length > 0 ? targets : [target];
  const effectiveKeyScope: FideCreateEnvironmentApiKeyScope = keyScope ?? {
    kind: "projects",
    projectIds: effectiveTargets.map((item) => item.projectId),
  };
  return { effectiveTargets, effectiveKeyScope };
}

function isMultiProjectScope(
  targets: ReadonlyArray<ClientProjectTarget>,
  keyScope: FideCreateEnvironmentApiKeyScope,
): boolean {
  return keyScope.kind === "environment" || targets.length > 1;
}

function describeProjectScope(
  keyScope: FideCreateEnvironmentApiKeyScope,
  targets: ReadonlyArray<ClientProjectTarget>,
  environmentLabel: string,
): string {
  if (keyScope.kind === "environment") {
    return targets.length === 1
      ? `Applies to all projects on ${environmentLabel} (currently ${targets[0]!.title}).`
      : `Applies to all ${targets.length} projects on ${environmentLabel}.`;
  }
  const shown = targets
    .slice(0, 3)
    .map((item) => item.title)
    .join(", ");
  const more = targets.length > 3 ? ` and ${targets.length - 3} more` : "";
  return `Applies to ${targets.length} selected projects: ${shown}${more}.`;
}

export function useClientAccessText(environment: EnvironmentPresentation) {
  const messages = useMessages();
  return (cause: Cause.Cause<unknown>) => {
    if (!isUnsupportedClientAccessRpc(cause)) return formatEnvironmentQueryError(cause, messages);
    return environment.serverConfig?.environment.capabilities.fideServer === true
      ? `Update Fide on ${environment.label} to set up the Client API.`
      : `${environment.label} runs T3 Code. The Client API requires a Fide server.`;
  };
}

function FixedStepPanel({ children }: { readonly children: ReactNode }) {
  return (
    <div
      data-slot="dialog-panel"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background/80 ring-1 ring-black/5 dark:bg-white/2 dark:ring-white/5"
    >
      <ScrollArea>
        <div className="px-6 py-5">{children}</div>
      </ScrollArea>
    </div>
  );
}

const requiredMark = (
  <span aria-hidden="true" className="text-destructive">
    *
  </span>
);

/**
 * Step 2 of the A2A / Client SDK wizard. A2A saves one project's Agent Card; the Client SDK creates
 * an Environment API key for the chosen scope, or lets the user continue with an existing one.
 */
export function FideClientConfigureStep({
  environment,
  environmentLabel,
  target,
  targets,
  keyScope,
  surface,
  onBack,
  onCancel,
  onContinue,
  onKeyCreated,
}: {
  readonly environment: EnvironmentPresentation;
  readonly environmentLabel: string;
  readonly target: ClientProjectTarget;
  /** SDK only: every project the setup covers. Defaults to `target`. */
  readonly targets?: ReadonlyArray<ClientProjectTarget> | undefined;
  /** SDK only: the scope of the key created here. Defaults to the covered projects. */
  readonly keyScope?: FideCreateEnvironmentApiKeyScope | undefined;
  readonly surface: ClientPanelSurface;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onContinue: () => void;
  /** SDK only: receives the secret of the key created here, for the Connect step to show. */
  readonly onKeyCreated?: ((key: CreatedKeySecret) => void) | undefined;
}) {
  const environmentId = environment.environmentId;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const result = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const accessText = useClientAccessText(environment);

  if (AsyncResult.isFailure(result)) {
    return (
      <>
        <FixedStepPanel>
          <SettingsGroup>
            <SettingsRow title="Client API unavailable" description={accessText(result.cause)} />
          </SettingsGroup>
        </FixedStepPanel>
        <WizardFooter>
          <Button type="button" variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" disabled>
            Next
          </Button>
        </WizardFooter>
      </>
    );
  }

  if (!AsyncResult.isSuccess(result)) {
    return (
      <>
        <FixedStepPanel>
          <ConfigureStepSkeleton surface={surface} />
        </FixedStepPanel>
        <WizardFooter>
          <Button type="button" variant="outline" onClick={onBack}>
            Back
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" disabled>
            Next
          </Button>
        </WizardFooter>
      </>
    );
  }

  const canWrite = canWriteAccess && canOperate;
  if (surface === "a2a") {
    return (
      <A2ACardConfigureForm
        key={target.projectId}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        target={target}
        card={result.value.a2aCards.find((candidate) => candidate.projectId === target.projectId)}
        canWrite={canWrite}
        onBack={onBack}
        onCancel={onCancel}
        onContinue={onContinue}
      />
    );
  }

  const { effectiveTargets, effectiveKeyScope } = resolveClientScope(target, targets, keyScope);
  return (
    <SdkKeyConfigureForm
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      targets={effectiveTargets}
      keyScope={effectiveKeyScope}
      scopeSummary={
        isMultiProjectScope(effectiveTargets, effectiveKeyScope)
          ? describeProjectScope(effectiveKeyScope, effectiveTargets, environmentLabel)
          : null
      }
      canWrite={canWrite}
      onBack={onBack}
      onCancel={onCancel}
      onContinue={onContinue}
      onKeyCreated={onKeyCreated}
    />
  );
}

/**
 * Step 3 of the A2A / Client SDK wizard: copyable endpoint URLs, the new key's secret, and the
 * Environment API keys that can reach what was configured.
 */
export function FideClientConnectStep({
  environment,
  target,
  targets,
  keyScope,
  surface,
  newKey,
  onBack,
  onDone,
}: {
  readonly environment: EnvironmentPresentation;
  readonly target: ClientProjectTarget;
  /** SDK only: every project the setup covers. Defaults to `target`. */
  readonly targets?: ReadonlyArray<ClientProjectTarget> | undefined;
  /** SDK only: the scope of keys that count as covering this setup. Defaults to the covered projects. */
  readonly keyScope?: FideCreateEnvironmentApiKeyScope | undefined;
  readonly surface: ClientPanelSurface;
  /** The key created in the Configure step, whose secret is shown once. */
  readonly newKey?: CreatedKeySecret | null | undefined;
  readonly onBack: () => void;
  readonly onDone: () => void;
}) {
  const environmentId = environment.environmentId;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const result = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const accessText = useClientAccessText(environment);
  const canWrite = canWriteAccess && canOperate;

  return (
    <>
      <FixedStepPanel>
        {AsyncResult.isFailure(result) ? (
          <SettingsGroup>
            <SettingsRow title="Client API unavailable" description={accessText(result.cause)} />
          </SettingsGroup>
        ) : !AsyncResult.isSuccess(result) ? (
          <ConnectStepSkeleton />
        ) : surface === "a2a" ? (
          <A2AConnectBody
            environment={environment}
            target={target}
            list={result.value}
            canWrite={canWrite}
            newKey={newKey ?? null}
          />
        ) : (
          <SdkConnectBody
            environment={environment}
            target={target}
            targets={targets}
            keyScope={keyScope}
            list={result.value}
            canWrite={canWrite}
            newKey={newKey ?? null}
          />
        )}
      </FixedStepPanel>
      <WizardFooter>
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </WizardFooter>
    </>
  );
}

function ConfigureStepSkeleton({ surface }: { readonly surface: ClientPanelSurface }) {
  return (
    <div role="status" aria-busy="true" className="space-y-4">
      <span className="sr-only">Loading project settings…</span>
      <Skeleton className="h-4 w-56" />
      <div className="space-y-4 rounded-xl border border-border/60 bg-card/50 p-4">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-4 w-32" />
          <Skeleton shape="pill" className="h-5 w-9" />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: surface === "a2a" ? 2 : 3 }, (_, index) => (
            <div key={index} className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton shape="card" className="h-9 w-full" />
            </div>
          ))}
        </div>
        <div className="space-y-1.5">
          <Skeleton className="h-3.5 w-44" />
          <Skeleton shape="card" className="h-14 w-full" />
        </div>
      </div>
    </div>
  );
}

function ConnectStepSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-5">
      <span className="sr-only">Loading endpoints and keys…</span>
      <div className="space-y-3 rounded-xl border border-border/60 bg-card/50 p-4">
        <Skeleton className="h-4 w-28" />
        <Skeleton shape="card" className="h-9 w-full" />
      </div>
      <div className="space-y-3 rounded-xl border border-border/60 bg-card/50 p-4">
        <Skeleton className="h-4 w-28" />
        <div className="flex items-center gap-2">
          <Skeleton shape="card" className="h-9 w-64" />
          <Skeleton shape="card" className="h-9 w-24" />
        </div>
      </div>
    </div>
  );
}

function ConfigureNotice({
  canWrite,
  environmentLabel,
}: {
  readonly canWrite: boolean;
  readonly environmentLabel: string;
}) {
  return canWrite ? null : (
    <p className="text-xs text-muted-foreground">
      Requires Manage access and Operate permissions on {environmentLabel}. You can continue to view
      existing endpoints and keys.
    </p>
  );
}

function ConfigureError({ error }: { readonly error: string | null }) {
  return error === null ? null : (
    <div
      role="alert"
      className="border-t border-destructive/30 bg-destructive/5 px-6 py-2.5 text-xs text-destructive"
    >
      {error}
    </div>
  );
}

function SdkKeyConfigureForm({
  environmentId,
  environmentLabel,
  targets,
  keyScope,
  scopeSummary,
  canWrite,
  onBack,
  onCancel,
  onContinue,
  onKeyCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly targets: ReadonlyArray<ClientProjectTarget>;
  readonly keyScope: FideCreateEnvironmentApiKeyScope;
  /** Set when the key covers several projects. */
  readonly scopeSummary: string | null;
  readonly canWrite: boolean;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onContinue: () => void;
  readonly onKeyCreated: ((key: CreatedKeySecret) => void) | undefined;
}) {
  const runCreate = useAtomCommand(createEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const hasProjectDefault = useHasProjectDefaultModels(
    environmentId,
    targets.map((item) => item.projectId),
  );

  const [name, setName] = useState("Client SDK key");
  // No default: an operator picks the access, so no key silently gets Full access.
  const [accessLevel, setAccessLevel] = useState<AuthMcpClientAccess | null>(null);
  const [threadVisibility, setThreadVisibility] =
    useState<FideClientThreadVisibility>("own-threads");
  const [turnLimitSeconds, setTurnLimitSeconds] = useState(
    String(FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS),
  );
  const [allowedOriginsText, setAllowedOriginsText] = useState("");
  const [modelSelection, setModelSelection] = useState<ModelSelection | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const disabled = !canWrite || busy;
  const ready = isSdkKeySetupReady(
    { name, accessLevel, turnLimitSeconds, modelSelection },
    { hasProjectDefaultModel: hasProjectDefault },
  );

  async function createKey() {
    if (accessLevel === null) {
      setError("Choose a permission level.");
      return;
    }
    const draft: KeyDraft = {
      ...newKeyDraft([]),
      name,
      protocols: ["sdk"],
      scopeMode: keyScope.kind,
      projectIds: keyScope.kind === "projects" ? keyScope.projectIds : [],
      accessLevel,
      threadVisibility,
      turnLimitSeconds,
      allowedOriginsText,
      modelSelection,
    };
    const settings = keyDraftSettings(draft);
    if ("error" in settings) {
      setError(settings.error);
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await runCreate({ environmentId, input: settings.settings });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
    onKeyCreated?.({ name: outcome.value.key.name, secret: outcome.value.secret });
    onContinue();
  }

  const heading =
    scopeSummary === null
      ? `Configure Client SDK for ${targets[0]!.title}`
      : "Configure Client SDK";

  return (
    <>
      <FixedStepPanel>
        <div className="space-y-4">
          <h3 className="text-sm font-medium text-foreground">{heading}</h3>
          <p className="text-xs text-muted-foreground">
            Your backend holds one Environment API key and mints per-thread browser tokens. Create a
            key for this scope, or continue to use one you already have.
          </p>
          {scopeSummary !== null ? (
            <p className="rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {scopeSummary}
            </p>
          ) : null}
          <ConfigureNotice canWrite={canWrite} environmentLabel={environmentLabel} />

          <form
            aria-busy={busy}
            className="space-y-4"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              void createKey();
            }}
          >
            <SettingsSection title="Client SDK key">
              <SettingsRow
                title={<>Key name {requiredMark}</>}
                description="Shown in External access."
                control={
                  <Input
                    name="keyName"
                    aria-label="Key name"
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setError(null);
                    }}
                    maxLength={100}
                    required
                    disabled={disabled}
                    className="w-56 sm:w-64"
                  />
                }
              />
              <SettingsRow
                title={<>Permissions {requiredMark}</>}
                description={
                  accessLevel === "full-access"
                    ? "Runs commands and edits files without approval as this environment's OS user. Use a dedicated sandbox for untrusted callers."
                    : "Also the runtime mode of turns this key starts. Runs unattended."
                }
                control={
                  <Select
                    value={accessLevel}
                    onValueChange={(value) => {
                      setAccessLevel(value as AuthMcpClientAccess);
                      setError(null);
                    }}
                    disabled={disabled}
                  >
                    <SelectTrigger size="sm" aria-label="Permissions" className="min-w-44">
                      <SelectValue>
                        {accessLevel === null ? "Choose…" : ACCESS_LEVEL_LABELS[accessLevel]}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {AuthMcpClientAccess.literals.map((level) => (
                        <SelectItem key={level} value={level}>
                          {ACCESS_LEVEL_LABELS[level]}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                }
              />
              <SettingsRow
                title="Threads"
                description="Whether the key sees only the threads it started, or every thread."
                control={
                  <Select
                    value={threadVisibility}
                    onValueChange={(value) =>
                      setThreadVisibility(value as FideClientThreadVisibility)
                    }
                    disabled={disabled}
                  >
                    <SelectTrigger size="sm" aria-label="Threads" className="min-w-44">
                      <SelectValue>{THREAD_VISIBILITY_LABELS[threadVisibility]}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      <SelectItem value="own-threads">Own threads</SelectItem>
                      <SelectItem value="all-threads">All threads</SelectItem>
                    </SelectPopup>
                  </Select>
                }
              />
              <SettingsRow
                title={hasProjectDefault ? "Model" : <>Model {requiredMark}</>}
                description={
                  modelSelection !== undefined
                    ? "Custom model for turns this key starts."
                    : hasProjectDefault
                      ? scopeSummary === null
                        ? "Using this project’s default model."
                        : "Using each project’s default model."
                      : scopeSummary === null
                        ? "No project default model is set. Choose a model for external turns."
                        : "Some projects have no default model. Choose a model for external turns."
                }
                control={
                  <KeyModelPicker
                    environmentId={environmentId}
                    projectIds={targets.map((item) => item.projectId)}
                    value={modelSelection}
                    onChange={(next) => {
                      setModelSelection(next);
                      setError(null);
                    }}
                    disabled={disabled}
                  />
                }
              />
              <SettingsRow
                title={<>Turn limit {requiredMark}</>}
                description="Seconds before an unattended turn is interrupted."
                control={
                  <div className="flex items-center gap-1.5">
                    <Input
                      name="turnLimitSeconds"
                      aria-label="Turn limit in seconds"
                      type="number"
                      min={FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}
                      max={FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS}
                      value={turnLimitSeconds}
                      onChange={(event) => {
                        setTurnLimitSeconds(event.target.value);
                        setError(null);
                      }}
                      required
                      disabled={disabled}
                      className="w-24 text-right"
                    />
                    <span className="text-xs text-muted-foreground">s</span>
                  </div>
                }
              />
              <div className="flex flex-col gap-2 px-3 py-3.5 sm:px-4">
                <label htmlFor="sdk-allowed-origins" className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">
                    Allowed browser origins (CORS)
                  </span>
                  <span className="text-xs text-muted-foreground">
                    One origin per line for browser SSE.
                  </span>
                </label>
                <Textarea
                  id="sdk-allowed-origins"
                  name="allowedOrigins"
                  rows={2}
                  value={allowedOriginsText}
                  onChange={(event) => setAllowedOriginsText(event.target.value)}
                  placeholder={"https://app.example.com\nhttp://localhost:5173"}
                  disabled={disabled}
                />
              </div>
            </SettingsSection>
          </form>
        </div>
      </FixedStepPanel>

      <ConfigureError error={error} />

      <WizardFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onBack}>
          Back
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        {canWrite ? (
          <>
            <Button type="button" variant="outline" disabled={busy} onClick={onContinue}>
              Use an existing key
            </Button>
            <Button type="button" disabled={busy || !ready} onClick={() => void createKey()}>
              {busy ? "Creating…" : "Create key & continue"}
            </Button>
          </>
        ) : (
          <Button type="button" onClick={onContinue}>
            Next
          </Button>
        )}
      </WizardFooter>
    </>
  );
}

function A2ACardConfigureForm({
  environmentId,
  environmentLabel,
  target,
  card,
  canWrite,
  onBack,
  onCancel,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly target: ClientProjectTarget;
  readonly card: FideProjectA2ACard | undefined;
  readonly canWrite: boolean;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onContinue: () => void;
}) {
  const runConfigure = useAtomCommand(configureA2ACardCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [title, setTitle] = useState(card?.title ?? target.title);
  const [description, setDescription] = useState(card?.description ?? "");
  const [requireAuthForCard, setRequireAuthForCard] = useState(card?.requireAuthForCard ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const draft = { title, description, requireAuthForCard };
  const dirty = isA2ACardDraftDirty(card, draft);
  const ready = isA2ACardDraftReady(draft);
  const disabled = !canWrite || busy;

  async function saveAndContinue() {
    if (!canWrite || !dirty) {
      onContinue();
      return;
    }
    if (title.trim() === "") {
      setError("Enter an agent name.");
      return;
    }
    if (title.trim().length > A2A_TITLE_MAX_LENGTH) {
      setError(`Agent name must be at most ${A2A_TITLE_MAX_LENGTH} characters.`);
      return;
    }
    if (description.trim() === "") {
      setError("Enter a description of what this agent does.");
      return;
    }
    if (description.trim().length > A2A_DESCRIPTION_MAX_LENGTH) {
      setError(`Agent description must be at most ${A2A_DESCRIPTION_MAX_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId: target.projectId,
        enabled: true,
        title: title.trim(),
        description: description.trim(),
        requireAuthForCard,
      },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
    onContinue();
  }

  return (
    <>
      <FixedStepPanel>
        <div className="space-y-4">
          <h3 className="text-sm font-medium text-foreground">
            Configure A2A Agent Card for {target.title}
          </h3>
          <p className="text-xs text-muted-foreground">
            The Agent Card describes this project to A2A v1.0 clients. Who may call it, and with
            which limits, is set on the API keys you choose in the next step.
          </p>
          <ConfigureNotice canWrite={canWrite} environmentLabel={environmentLabel} />

          <form
            aria-busy={busy}
            className="space-y-4"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              void saveAndContinue();
            }}
          >
            <SettingsSection title="Agent Card">
              <SettingsRow
                title={<>Agent name {requiredMark}</>}
                description="Published in the Agent Card."
                control={
                  <Input
                    name="a2aTitle"
                    aria-label="Agent name"
                    value={title}
                    onChange={(event) => {
                      setTitle(event.target.value);
                      setError(null);
                    }}
                    placeholder={target.title}
                    maxLength={A2A_TITLE_MAX_LENGTH}
                    required
                    disabled={disabled}
                    className="w-56 sm:w-64"
                  />
                }
              />
              <div className="flex flex-col gap-2 px-3 py-3.5 sm:px-4">
                <label htmlFor="a2a-description" className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">
                    Description {requiredMark}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    What this agent does, published in the Agent Card.
                  </span>
                </label>
                <Textarea
                  id="a2a-description"
                  name="a2aDescription"
                  rows={3}
                  value={description}
                  onChange={(event) => {
                    setDescription(event.target.value);
                    setError(null);
                  }}
                  placeholder="What this agent does"
                  maxLength={A2A_DESCRIPTION_MAX_LENGTH}
                  disabled={disabled}
                />
              </div>
              <SettingsRow
                title="Require authentication for the Agent Card"
                description="A2A calls always need credentials. Turn this on to require them to read the Agent Card too."
                control={
                  <Switch
                    aria-label="Require authentication for the Agent Card"
                    checked={requireAuthForCard}
                    onCheckedChange={setRequireAuthForCard}
                    disabled={disabled}
                  />
                }
              />
            </SettingsSection>
          </form>
        </div>
      </FixedStepPanel>

      <ConfigureError error={error} />

      <WizardFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onBack}>
          Back
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={busy || (canWrite && dirty && !ready)}
          onClick={() => void saveAndContinue()}
        >
          {busy ? "Saving…" : !canWrite || !dirty ? "Next" : "Save & continue"}
        </Button>
      </WizardFooter>
    </>
  );
}

function SdkConnectBody({
  environment,
  target,
  targets,
  keyScope,
  list,
  canWrite,
  newKey,
}: {
  readonly environment: EnvironmentPresentation;
  readonly target: ClientProjectTarget;
  readonly targets: ReadonlyArray<ClientProjectTarget> | undefined;
  readonly keyScope: FideCreateEnvironmentApiKeyScope | undefined;
  readonly list: FideClientListResult;
  readonly canWrite: boolean;
  readonly newKey: CreatedKeySecret | null;
}) {
  const environmentId = environment.environmentId;
  const { effectiveTargets, effectiveKeyScope } = resolveClientScope(target, targets, keyScope);
  const multiProject = isMultiProjectScope(effectiveTargets, effectiveKeyScope);
  const projectIds = effectiveTargets.map((item) => item.projectId);
  const keys = list.keys.filter(
    (key) => key.protocols.includes("sdk") && keyCoversScope(key, effectiveKeyScope, projectIds),
  );
  const heading = multiProject
    ? effectiveKeyScope.kind === "environment"
      ? `All projects on ${environment.label}`
      : `${effectiveTargets.length} selected projects`
    : target.title;

  return (
    <div className="space-y-5">
      <div className="min-w-0 space-y-0.5">
        <h3 className="truncate text-sm font-medium text-foreground">{heading}</h3>
        <p className="text-xs text-muted-foreground">
          {multiProject
            ? "Connect @fide-work/client from your backend. One Client SDK key below covers every project in scope."
            : "Connect @fide-work/client from your backend using the endpoint and a Client SDK key below."}
        </p>
      </div>

      <SettingsSection title={multiProject ? "Project endpoints" : "Endpoint"}>
        <div className="flex flex-col gap-3 px-3 py-4 sm:px-4">
          <ClientApiEndpointRows
            environmentId={environmentId}
            projectIds={effectiveKeyScope.kind === "environment" ? null : projectIds}
          />
          <ClientSdkSnippet
            environmentId={environmentId}
            projectIds={effectiveKeyScope.kind === "environment" ? null : projectIds}
          />
        </div>
      </SettingsSection>

      <SettingsSection title="Client SDK keys">
        <div className="flex flex-col gap-3 px-3 py-4 sm:px-4">
          <ConnectKeys
            environmentId={environmentId}
            keys={keys}
            canWrite={canWrite}
            initialSecret={newKey}
            emptyText={
              effectiveKeyScope.kind === "environment"
                ? "No all-projects Client SDK key yet. Go back to Configure to create one."
                : multiProject
                  ? "No Client SDK key covers every selected project yet. Go back to Configure to create one."
                  : "No Client SDK key covers this project yet. Go back to Configure to create one."
            }
          />
          <ProviderAccountNote environmentLabel={environment.label} />
        </div>
      </SettingsSection>
    </div>
  );
}

function A2AConnectBody({
  environment,
  target,
  list,
  canWrite,
  newKey,
}: {
  readonly environment: EnvironmentPresentation;
  readonly target: ClientProjectTarget;
  readonly list: FideClientListResult;
  readonly canWrite: boolean;
  readonly newKey: CreatedKeySecret | null;
}) {
  const environmentId = environment.environmentId;
  const card = list.a2aCards.find((candidate) => candidate.projectId === target.projectId);
  const active = card?.enabled === true;
  const keys = list.keys.filter(
    (key) => key.protocols.includes("a2a") && keyScopeIncludesProject(key.scope, target.projectId),
  );
  const oauthAppCount = (list.oauthGrants ?? []).filter(
    (grant) =>
      grant.protocol === "a2a" &&
      (grant.projectIds === null || grant.projectIds.includes(target.projectId)),
  ).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-medium text-foreground">{target.title}</h3>
            <Badge size="sm" variant="outline">
              {active ? "A2A" : "Off"}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Connect an A2A v1.0 client using the URLs below and an API key or OAuth.
          </p>
        </div>
        {active && card !== undefined && canWrite ? (
          <TurnOffA2AButton environmentId={environmentId} card={card} projectTitle={target.title} />
        ) : null}
      </div>

      <SettingsSection title="Endpoints">
        <div className="flex flex-col gap-3 px-3 py-4 sm:px-4">
          {active ? (
            <A2AEndpointRows environmentId={environmentId} projectIds={[target.projectId]} />
          ) : (
            <p className="text-xs text-muted-foreground">
              The A2A Agent Card is currently off for {target.title}. Go back to Configure to turn
              it on.
            </p>
          )}
        </div>
      </SettingsSection>

      <SettingsSection title="OAuth">
        <div className="px-3 py-4 text-xs text-muted-foreground sm:px-4">
          OAuth-capable A2A clients can sign in from the Agent Card; no key is needed. Approved apps
          are listed, and can be revoked, under External access.{" "}
          {oauthAppCount === 0
            ? "No OAuth apps are connected to this project yet."
            : oauthAppCount === 1
              ? "1 OAuth app is connected to this project."
              : `${oauthAppCount} OAuth apps are connected to this project.`}
        </div>
      </SettingsSection>

      <SettingsSection title="A2A API keys">
        <div className="flex flex-col gap-3 px-3 py-4 sm:px-4">
          <ConnectKeys
            environmentId={environmentId}
            keys={keys}
            canWrite={canWrite}
            initialSecret={newKey}
            emptyText="No A2A key reaches this project yet."
            create={
              canWrite
                ? {
                    protocols: ["a2a"],
                    scope: { kind: "projects", projectIds: [target.projectId] },
                  }
                : undefined
            }
          />
          <ProviderAccountNote environmentLabel={environment.label} />
        </div>
      </SettingsSection>
    </div>
  );
}

function ProviderAccountNote({ environmentLabel }: { readonly environmentLabel: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      External turns use {environmentLabel}’s provider account. For multi-user or customer-facing
      apps, use a provider API key or commercial account whose terms allow it.
    </p>
  );
}

function TurnOffA2AButton({
  environmentId,
  card,
  projectTitle,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: FideProjectA2ACard;
  readonly projectTitle: string;
}) {
  const runConfigure = useAtomCommand(configureA2ACardCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function turnOff() {
    const confirmed = await requestConfirmDialog(
      `Turn off A2A for "${projectTitle}"? New requests will be rejected and active streams will close immediately.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setError(null);
    const outcome = await runConfigure({ environmentId, input: { ...card, enabled: false } });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => void turnOff()}
      >
        {busy ? "Turning off…" : "Turn off A2A"}
      </Button>
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function describeKeyScopeForProject(
  key: FideEnvironmentApiKey,
  projectTitles: ReadonlyMap<ProjectId, string>,
): string {
  if (key.scope.kind === "environment") return "All projects";
  if (key.scope.projectIds.length === 0) return "No projects";
  if (key.scope.projectIds.length === 1) {
    const id = key.scope.projectIds[0]!;
    return projectTitles.get(id) ?? id;
  }
  const names = key.scope.projectIds.map((id) => projectTitles.get(id) ?? id);
  return names.length <= 2 ? names.join(", ") : `${names.length} projects`;
}

/**
 * The Environment API keys relevant to a wizard run, with the secret of a key created a moment ago.
 * `create` adds a form that makes a new key with fixed protocols and scope.
 */
function ConnectKeys({
  environmentId,
  keys,
  canWrite,
  initialSecret,
  emptyText,
  create,
}: {
  readonly environmentId: EnvironmentId;
  readonly keys: ReadonlyArray<FideEnvironmentApiKey>;
  readonly canWrite: boolean;
  readonly initialSecret: CreatedKeySecret | null;
  readonly emptyText: string;
  readonly create?:
    | {
        readonly protocols: ReadonlyArray<FideExternalProtocol>;
        readonly scope: FideCreateEnvironmentApiKeyScope;
      }
    | undefined;
}) {
  const runRevoke = useAtomCommand(revokeEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const allProjects = useProjects();
  const projectTitles = new Map<ProjectId, string>(
    selectClientProjects(allProjects, environmentId).map((project) => [
      project.projectId,
      project.title,
    ]),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<CreatedKeySecret | null>(initialSecret);
  const [editingKey, setEditingKey] = useState<FideEnvironmentApiKey | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  async function revoke(keyId: string, name: string) {
    const confirmed = await requestConfirmDialog(
      `Revoke "${name}"? Apps using this key and any active streams minted by it stop working right away.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setError(null);
    const outcome = await runRevoke({ environmentId, input: { keyId } });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
  }

  return (
    <div className="flex flex-col gap-3">
      {revealed !== null ? (
        <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                Copy your new key “{revealed.name}”
              </p>
              <p className="text-xs text-muted-foreground">
                Shown once. Store it on your app&apos;s server (never in browser code).
              </p>
            </div>
            <Button type="button" size="xs" variant="ghost" onClick={() => setRevealed(null)}>
              Dismiss
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-background/80 px-2.5 py-1.5 font-mono text-xs text-foreground">
              {revealed.secret}
            </code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => copyToClipboard(revealed.secret)}
            >
              {isCopied ? "Copied" : "Copy key"}
            </Button>
          </div>
        </div>
      ) : null}

      {keys.length === 0 ? (
        <span className="text-xs text-muted-foreground">{emptyText}</span>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
          {keys.map((key) => (
            <li key={key.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{key.name}</span>
              {key.enabled ? null : (
                <Badge variant="outline" size="sm">
                  Off
                </Badge>
              )}
              {key.protocols.map((protocol) => (
                <Badge key={protocol} variant="outline" size="sm">
                  {PROTOCOL_LABELS[protocol]}
                </Badge>
              ))}
              <Badge variant="outline" size="sm">
                {describeKeyScopeForProject(key, projectTitles)}
              </Badge>
              <Badge variant="outline" size="sm">
                {ACCESS_LEVEL_LABELS[key.accessLevel]}
              </Badge>
              <Badge variant="outline" size="sm">
                {THREAD_VISIBILITY_LABELS[key.threadVisibility]}
              </Badge>
              <Badge variant="outline" size="sm">
                {key.turnLimitSeconds}s
              </Badge>
              <code className="hidden text-xs text-muted-foreground sm:inline">{key.prefix}…</code>
              {canWrite ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setEditingKey(key)}
                >
                  Edit
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!canWrite || busy}
                onClick={() => void revoke(key.id, key.name)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}

      {create !== undefined ? (
        <CreateConnectKeyForm
          environmentId={environmentId}
          protocols={create.protocols}
          scope={create.scope}
          onCreated={(key) => {
            setRevealed(key);
            reload();
          }}
        />
      ) : null}

      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <FideEnvironmentApiKeyEditDialog
        environmentId={environmentId}
        apiKey={editingKey}
        onClose={() => setEditingKey(null)}
        onSaved={reload}
      />
    </div>
  );
}

function CreateConnectKeyForm({
  environmentId,
  protocols,
  scope,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly protocols: ReadonlyArray<FideExternalProtocol>;
  readonly scope: FideCreateEnvironmentApiKeyScope;
  readonly onCreated: (key: CreatedKeySecret) => void;
}) {
  const runCreate = useAtomCommand(createEnvironmentApiKeyCommand, clientAccessCommandOptions);
  const [name, setName] = useState("");
  const [accessLevel, setAccessLevel] = useState<AuthMcpClientAccess>("auto");
  const [threadVisibility, setThreadVisibility] =
    useState<FideClientThreadVisibility>("own-threads");
  const [turnLimitSeconds, setTurnLimitSeconds] = useState(
    String(FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const settings = keyDraftSettings({
      ...newKeyDraft([]),
      name,
      protocols,
      scopeMode: scope.kind,
      projectIds: scope.kind === "projects" ? scope.projectIds : [],
      accessLevel,
      threadVisibility,
      turnLimitSeconds,
    });
    if ("error" in settings) {
      setError(settings.error);
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await runCreate({ environmentId, input: settings.settings });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    setName("");
    onCreated({ name: outcome.value.key.name, secret: outcome.value.secret });
  }

  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
      <div className="flex items-center gap-2">
        <Input
          name="name"
          aria-label="Key name"
          placeholder="Key name (e.g. Partner agent)"
          maxLength={100}
          required
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
          disabled={busy}
          className="min-w-0 flex-1"
        />
        <Button type="submit" variant="outline" className="shrink-0" disabled={busy}>
          Create key
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Permissions</span>
          <Select
            value={accessLevel}
            onValueChange={(value) => setAccessLevel(value as AuthMcpClientAccess)}
            disabled={busy}
          >
            <SelectTrigger size="sm" aria-label="Permissions">
              <SelectValue>{ACCESS_LEVEL_LABELS[accessLevel]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              {AuthMcpClientAccess.literals.map((level) => (
                <SelectItem key={level} value={level}>
                  {ACCESS_LEVEL_LABELS[level]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Threads</span>
          <Select
            value={threadVisibility}
            onValueChange={(value) => setThreadVisibility(value as FideClientThreadVisibility)}
            disabled={busy}
          >
            <SelectTrigger size="sm" aria-label="Threads">
              <SelectValue>{THREAD_VISIBILITY_LABELS[threadVisibility]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="own-threads">Own threads</SelectItem>
              <SelectItem value="all-threads">All threads</SelectItem>
            </SelectPopup>
          </Select>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Turn limit (seconds)</span>
          <Input
            aria-label="Turn limit in seconds"
            type="number"
            min={FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}
            max={FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS}
            value={turnLimitSeconds}
            onChange={(event) => {
              setTurnLimitSeconds(event.target.value);
              setError(null);
            }}
            required
            disabled={busy}
          />
        </div>
      </div>

      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}
