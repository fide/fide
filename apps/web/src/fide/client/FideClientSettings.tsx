import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS,
  FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS,
  type EnvironmentId,
  type FideClientA2ASettings,
  type FideClientProjectEntry,
  type ProjectId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { getRouteApi } from "@tanstack/react-router";
import type * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { useMessages } from "gt-react";
import { ChevronRightIcon, CopyIcon } from "lucide-react";
import { useContext, useState, type FormEvent, type ReactNode } from "react";

import { runtimeModeConfig, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
import { ITEM_ROW_CLASSNAME } from "~/components/settings/itemRows";
import { FoldedSettingsSection } from "~/components/settings/FoldedSettingsSection";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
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
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import type { EnvironmentPresentation } from "~/state/environments";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { describeFailure } from "../plugins/pluginScope";
import {
  FideSettingsDetailBackLink,
  useFideSettingsDetailBackNav,
} from "../plugins/FidePluginBreadcrumb";
import {
  clientAccessCommandOptions,
  clientAccessList,
  configureClientAccessCommand,
  createClientKeyCommand,
  isUnsupportedClientAccessRpc,
  revokeClientKeyCommand,
} from "./clientCommands";
import { a2aAgentCardUrl, a2aEndpointUrl, clientApiEndpoint } from "./clientEndpoint";
import {
  resolveClientProject,
  selectClientProjects,
  type ClientProjectTarget,
} from "./clientSettings.logic";

const A2A_TITLE_MAX_LENGTH = 200;
const A2A_DESCRIPTION_MAX_LENGTH = 2000;

const route = getRouteApi("/_chat/settings/access");

export const CLIENT_API_NOTE =
  "The Client API lets an external custom client mint short-lived thread tokens and stream turns directly from an environment using the project's default model and the permission mode you choose. External client turns run on that environment's signed-in provider account; for multi-user or customer-facing apps, use an API key or commercial account whose terms allow it.";

const useReloadList = (environmentId: EnvironmentId) => {
  const registry = useContext(RegistryContext);
  return () => registry.refresh(clientAccessList({ environmentId, input: {} }));
};

const failureText = (outcome: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => describeFailure(squashAtomCommandFailure(outcome));

function useClientAccessText(environment: EnvironmentPresentation) {
  const messages = useMessages();
  return (cause: Cause.Cause<unknown>) => {
    if (!isUnsupportedClientAccessRpc(cause)) return formatEnvironmentQueryError(cause, messages);
    return environment.serverConfig?.environment.capabilities.fideServer === true
      ? `Update Fide on ${environment.label} to set up the Client API.`
      : `${environment.label} runs T3 Code. The Client API requires a Fide server.`;
  };
}

const isConnected = (environment: EnvironmentPresentation) =>
  environment.connection.phase === "connected";

const offlineRow = (environment: EnvironmentPresentation) => (
  <SettingsRow
    title="Environment offline"
    description={`Connect to ${environment.label} to manage its Client API.`}
  />
);

/**
 * Settings → Sharing & access → Client API: which of the selected environment's projects custom
 * clients can run turns in. Folded by default; a project opens its own page (`?clientProject=`).
 */
export function FideClientApiSection({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  return isConnected(environment) ? (
    <ConnectedClientApiSection environment={environment} />
  ) : (
    <FoldedSettingsSection id="client-api" title="Client API" summary="Offline">
      {offlineRow(environment)}
    </FoldedSettingsSection>
  );
}

function ConnectedClientApiSection({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const navigate = route.useNavigate();
  const targets = selectClientProjects(useProjects(), environment.environmentId);
  const result = useAtomValue(
    clientAccessList({ environmentId: environment.environmentId, input: {} }),
  );
  const accessText = useClientAccessText(environment);
  const entries = AsyncResult.isSuccess(result)
    ? new Map(result.value.projects.map((entry) => [entry.projectId, entry]))
    : null;
  const enabledCount =
    entries === null
      ? 0
      : targets.filter((target) => entries.get(target.projectId)?.enabled === true).length;
  const summary = AsyncResult.isFailure(result)
    ? "Unavailable"
    : entries === null
      ? null
      : targets.length === 0
        ? "No projects"
        : `On for ${enabledCount} of ${targets.length} ${targets.length === 1 ? "project" : "projects"}`;

  return (
    <FoldedSettingsSection id="client-api" title="Client API" summary={summary}>
      {AsyncResult.isFailure(result) ? (
        <SettingsRow title="Client API unavailable" description={accessText(result.cause)} />
      ) : entries === null ? (
        <SettingsRow title="Loading…" />
      ) : targets.length === 0 ? (
        <SettingsRow
          title="No projects"
          description="Add a project to this environment to enable the Client API."
        />
      ) : (
        <ScrollArea scrollFade chainVerticalScroll className="max-h-[22.5rem]">
          {targets.map((target) => (
            <ClientProjectRow
              key={target.projectId}
              target={target}
              entry={entries.get(target.projectId)}
              onOpen={() =>
                void navigate({
                  search: (prev) => ({ ...prev, clientProject: target.projectId }),
                  resetScroll: false,
                })
              }
            />
          ))}
        </ScrollArea>
      )}
      <p className="px-3 py-3 text-xs text-muted-foreground sm:px-4">{CLIENT_API_NOTE}</p>
    </FoldedSettingsSection>
  );
}

function ClientProjectRow({
  target,
  entry,
  onOpen,
}: {
  readonly target: ClientProjectTarget;
  readonly entry: FideClientProjectEntry | undefined;
  readonly onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className={cn(
        ITEM_ROW_CLASSNAME,
        "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
      onClick={onOpen}
    >
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{target.title}</span>
      {entry?.enabled === true ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <Badge variant="outline">Client API</Badge>
          {entry.a2a !== undefined ? <Badge variant="outline">A2A</Badge> : null}
          <Badge variant="outline">
            {entry.keys.length === 1 ? "1 key" : `${entry.keys.length} keys`}
          </Badge>
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">Off</span>
      )}
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** The page `?clientProject=` opens on Sharing & access, in place of the rest of that page. */
export function FideClientProjectPage({
  environment,
  projectId,
  environmentPicker,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectId: string;
  readonly environmentPicker: ReactNode;
}) {
  const projects = useProjects();
  const back = useFideSettingsDetailBackNav("/settings/access");
  const target = isConnected(environment)
    ? resolveClientProject(selectClientProjects(projects, environment.environmentId), projectId)
    : null;
  return (
    <SettingsPageContainer>
      {environmentPicker}
      {back === null ? null : <FideSettingsDetailBackLink target={back} />}
      {!isConnected(environment) ? (
        <SettingsGroup>{offlineRow(environment)}</SettingsGroup>
      ) : target === null ? (
        <SettingsGroup>
          <SettingsRow
            title="Project not found"
            description={`${environment.label} has no project with this ID.`}
          />
        </SettingsGroup>
      ) : (
        <div className="flex flex-col gap-6">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 sm:px-4">
            <h2 className="min-w-0 truncate text-lg font-semibold text-foreground">
              {target.title}
            </h2>
            <Badge variant="outline">{environment.label}</Badge>
          </div>
          <FideClientProjectPanel
            key={target.projectId}
            environment={environment}
            target={target}
            surface="all"
          />
        </div>
      )}
    </SettingsPageContainer>
  );
}

export type ClientPanelSurface = "all" | "sdk" | "a2a";

/**
 * One project's Client API settings, endpoint, and Server API keys. Keep it keyed by project:
 * drafts and revealed keys belong to one project.
 */
export function FideClientProjectPanel({
  environment,
  target,
  surface = "all",
}: {
  readonly environment: EnvironmentPresentation;
  readonly target: ClientProjectTarget;
  readonly surface?: ClientPanelSurface;
}) {
  const environmentId = environment.environmentId;
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const result = useAtomValue(clientAccessList({ environmentId, input: {} }));
  const accessText = useClientAccessText(environment);

  return AsyncResult.isFailure(result) ? (
    <SettingsGroup>
      <SettingsRow title="Client API unavailable" description={accessText(result.cause)} />
    </SettingsGroup>
  ) : !AsyncResult.isSuccess(result) ? (
    <FideClientProjectSkeleton surface={surface} />
  ) : (
    <ProjectClientPanel
      environmentId={environmentId}
      projectId={target.projectId}
      projectTitle={target.title}
      entry={result.value.projects.find((entry) => entry.projectId === target.projectId)}
      canWrite={canWriteAccess && canOperate}
      surface={surface}
    />
  );
}

function FideClientProjectSkeleton({ surface }: { readonly surface: ClientPanelSurface }) {
  const showSdk = surface !== "a2a";
  const showA2A = surface !== "sdk";
  return (
    <div role="status" aria-busy="true" className="space-y-5">
      <span className="sr-only">Loading project settings…</span>
      <div className="space-y-4 rounded-xl border border-border/60 bg-card/50 p-4">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-4 w-32" />
          <Skeleton shape="pill" className="h-5 w-9" />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton shape="card" className="h-9 w-full" />
            </div>
          ))}
        </div>
        {showSdk ? (
          <div className="space-y-1.5">
            <Skeleton className="h-3.5 w-44" />
            <Skeleton shape="card" className="h-14 w-full" />
          </div>
        ) : null}
        {showA2A && !showSdk ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton shape="card" className="h-9 w-full" />
            </div>
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton shape="card" className="h-14 w-full" />
            </div>
          </div>
        ) : null}
      </div>
      <Skeleton shape="card" className="h-8 w-20" />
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

function ProjectClientPanel({
  environmentId,
  projectId,
  projectTitle,
  entry,
  canWrite,
  surface,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly entry: FideClientProjectEntry | undefined;
  readonly canWrite: boolean;
  readonly surface: ClientPanelSurface;
}) {
  const showSdk = surface !== "a2a";
  const showA2A = surface !== "sdk";
  const a2aOnly = surface === "a2a";
  const messages = useMessages();
  const runConfigure = useAtomCommand(configureClientAccessCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [enabled, setEnabled] = useState(entry?.enabled ?? false);
  // No default: an operator picks the mode, so no endpoint silently gets Full access.
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode | null>(entry?.runtimeMode ?? null);
  const [turnLimitSeconds, setTurnLimitSeconds] = useState(
    String(entry?.turnLimitSeconds ?? FIDE_CLIENT_DEFAULT_TURN_LIMIT_SECONDS),
  );
  const [allowedOriginsText, setAllowedOriginsText] = useState(
    entry?.allowedOrigins.join("\n") ?? "",
  );
  const [a2aEnabled, setA2aEnabled] = useState(entry?.enabled === true && entry.a2a !== undefined);
  const [a2aTitle, setA2aTitle] = useState(entry?.a2a?.title ?? projectTitle);
  const [a2aDescription, setA2aDescription] = useState(entry?.a2a?.description ?? "");
  const [requireAuthForCard, setRequireAuthForCard] = useState(
    entry?.a2a?.requireAuthForCard ?? false,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const effectiveEnabled = a2aOnly ? (a2aEnabled ? true : (entry?.enabled ?? false)) : enabled;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (runtimeMode === null) {
      setError("Choose a permission mode.");
      return;
    }
    const turnLimitRaw = Number(turnLimitSeconds);
    if (
      !Number.isInteger(turnLimitRaw) ||
      turnLimitRaw < FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS ||
      turnLimitRaw > FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS
    ) {
      setError(
        `Turn limit must be ${FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}–${FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS} seconds.`,
      );
      return;
    }
    const allowedOrigins = showSdk
      ? allowedOriginsText
          .split(/[\n,]+/)
          .map((origin) => origin.trim())
          .filter((origin) => origin !== "")
      : (entry?.allowedOrigins ?? []);

    let a2a: FideClientA2ASettings | undefined;
    if (!showA2A) {
      a2a = entry?.a2a;
    } else if (effectiveEnabled && a2aEnabled) {
      const title = a2aTitle.trim();
      const description = a2aDescription.trim();
      if (title === "") {
        setError("Enter an agent name.");
        return;
      }
      if (title.length > A2A_TITLE_MAX_LENGTH) {
        setError(`Agent name must be at most ${A2A_TITLE_MAX_LENGTH} characters.`);
        return;
      }
      if (description === "") {
        setError("Enter an agent description.");
        return;
      }
      if (description.length > A2A_DESCRIPTION_MAX_LENGTH) {
        setError(`Agent description must be at most ${A2A_DESCRIPTION_MAX_LENGTH} characters.`);
        return;
      }
      a2a = { title, description, requireAuthForCard };
    } else if (!effectiveEnabled && a2aEnabled) {
      a2a = entry?.a2a;
    }

    setBusy(true);
    setError(null);
    setSaved(false);
    const outcome = await runConfigure({
      environmentId,
      input: {
        projectId,
        enabled: effectiveEnabled,
        runtimeMode,
        turnLimitSeconds: turnLimitRaw,
        allowedOrigins,
        ...(entry?.modelSelection === undefined ? {} : { modelSelection: entry.modelSelection }),
        ...(a2a === undefined ? {} : { a2a }),
      },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    setSaved(true);
    reload();
  }

  const disabled = !canWrite || busy;
  const rowClassName = "flex flex-col gap-4 px-3 py-4 sm:px-4";
  const runtimeFields = (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Permission mode</span>
        <Select
          value={runtimeMode}
          onValueChange={(value) => setRuntimeMode(value as RuntimeMode)}
          disabled={disabled}
        >
          <SelectTrigger aria-label="Permission mode" className="w-full">
            <SelectValue>
              {runtimeMode === null ? "Choose…" : messages(runtimeModeConfig[runtimeMode].label)}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {runtimeModeOptions.map((mode) => (
              <SelectItem key={mode} value={mode}>
                {messages(runtimeModeConfig[mode].label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {runtimeMode === "full-access" ? (
          <span className="text-xs text-muted-foreground">
            Runs commands and edits files without approval.
          </span>
        ) : runtimeMode === null ? (
          <span className="text-xs text-muted-foreground">Required. Runs unattended.</span>
        ) : null}
      </div>
      <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
        Turn limit (s)
        <Input
          name="turnLimitSeconds"
          type="number"
          min={FIDE_CLIENT_MIN_TURN_LIMIT_SECONDS}
          max={FIDE_CLIENT_MAX_TURN_LIMIT_SECONDS}
          value={turnLimitSeconds}
          onChange={(event) => setTurnLimitSeconds(event.target.value)}
          required
          disabled={disabled}
        />
      </label>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Model</span>
        <div className="flex h-9 items-center truncate rounded-md border border-border/60 bg-muted/40 px-2.5 text-sm text-muted-foreground">
          {entry?.modelSelection?.model ?? "Project default"}
        </div>
      </div>
    </div>
  );

  const a2aFields = (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
          Agent name
          <Input
            name="a2aTitle"
            value={a2aTitle}
            onChange={(event) => setA2aTitle(event.target.value)}
            placeholder={projectTitle}
            maxLength={A2A_TITLE_MAX_LENGTH}
            required
            disabled={disabled}
          />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
          Description
          <Textarea
            name="a2aDescription"
            rows={2}
            value={a2aDescription}
            onChange={(event) => setA2aDescription(event.target.value)}
            placeholder="What this agent does"
            maxLength={A2A_DESCRIPTION_MAX_LENGTH}
            required
            disabled={disabled}
          />
        </label>
      </div>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span className="flex flex-col gap-0.5">
          <span>Require API key for Agent Card</span>
          <span className="text-xs text-muted-foreground">
            Off allows unauthenticated Agent Card reads.
          </span>
        </span>
        <Switch
          checked={requireAuthForCard}
          onCheckedChange={setRequireAuthForCard}
          disabled={disabled}
        />
      </label>
    </>
  );

  return (
    <div className="flex flex-col gap-5">
      {!canWrite ? (
        <p className="text-xs text-muted-foreground">
          Requires Manage access and Operate permissions on this environment.
        </p>
      ) : null}
      <form className="flex flex-col gap-5" aria-busy={busy} onSubmit={(event) => void save(event)}>
        {a2aOnly ? (
          <SettingsSection title="Configuration">
            <div className={rowClassName}>
              <label className="flex items-center justify-between gap-3 text-sm font-medium">
                <span>Enable A2A v1.0</span>
                <Switch
                  checked={a2aEnabled}
                  onCheckedChange={(checked) => {
                    setA2aEnabled(checked);
                    if (checked) setEnabled(true);
                  }}
                  disabled={disabled}
                />
              </label>
              {a2aEnabled ? (
                <>
                  {runtimeFields}
                  {a2aFields}
                </>
              ) : null}
              {entry?.enabled === true && entry.a2a !== undefined ? (
                <A2AEndpointRows environmentId={environmentId} projectId={projectId} />
              ) : null}
            </div>
          </SettingsSection>
        ) : (
          <>
            <SettingsSection title={surface === "sdk" ? "Configuration" : "Client API"}>
              <div className={rowClassName}>
                <label className="flex items-center justify-between gap-3 text-sm font-medium">
                  <span>Enable Client API</span>
                  <Switch checked={enabled} onCheckedChange={setEnabled} disabled={disabled} />
                </label>
                {runtimeFields}
                <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
                  Allowed browser origins (CORS)
                  <Textarea
                    name="allowedOrigins"
                    rows={2}
                    value={allowedOriginsText}
                    onChange={(event) => setAllowedOriginsText(event.target.value)}
                    placeholder={"https://app.example.com\nhttp://localhost:5173"}
                    disabled={disabled}
                  />
                  <span className="font-normal text-muted-foreground">
                    One origin per line for browser SSE.
                  </span>
                </label>
                {entry?.enabled === true ? (
                  <EndpointRow environmentId={environmentId} projectId={projectId} />
                ) : null}
              </div>
            </SettingsSection>
            {enabled && showA2A ? (
              <SettingsSection title="A2A v1.0">
                <div className={rowClassName}>
                  <label className="flex items-center justify-between gap-3 text-sm font-medium">
                    <span>Enable A2A v1.0</span>
                    <Switch
                      checked={a2aEnabled}
                      onCheckedChange={setA2aEnabled}
                      disabled={disabled}
                    />
                  </label>
                  {a2aEnabled ? a2aFields : null}
                  {entry?.enabled === true && entry.a2a !== undefined ? (
                    <A2AEndpointRows environmentId={environmentId} projectId={projectId} />
                  ) : null}
                </div>
              </SettingsSection>
            ) : null}
          </>
        )}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="outline" disabled={disabled}>
            {busy ? "Saving…" : "Save"}
          </Button>
          {error !== null ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : saved ? (
            <p className="text-sm text-muted-foreground">Saved.</p>
          ) : null}
        </div>
      </form>

      <SettingsSection title="Server API keys">
        <div className={rowClassName}>
          {entry !== undefined ? (
            <KeysList environmentId={environmentId} entry={entry} canWrite={canWrite} />
          ) : (
            <p className="text-xs text-muted-foreground">Save settings to create keys.</p>
          )}
        </div>
      </SettingsSection>
    </div>
  );
}

function EndpointRow({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  if (prepared === null) return null;
  const endpoint = clientApiEndpoint(
    { targetTag: prepared.target._tag, httpBaseUrl: prepared.httpBaseUrl },
    projectId,
  );
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">Endpoint</span>
      {endpoint.kind === "direct" ? (
        <>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 text-xs">
              {endpoint.url}
            </code>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Copy endpoint URL"
              onClick={() => copyToClipboard(endpoint.url)}
            >
              <CopyIcon aria-hidden className="size-4" />
            </Button>
            {isCopied ? <span className="text-xs text-muted-foreground">Copied</span> : null}
          </div>
          {endpoint.reach !== "public" ? (
            <span className="text-xs text-muted-foreground">
              {endpoint.reach === "loopback" ? "Loopback only." : "Local network only."} Use this
              environment&apos;s public HTTPS origin for remote apps.
            </span>
          ) : null}
        </>
      ) : (
        <span className="text-xs text-muted-foreground">
          Direct HTTPS origin required (relay does not proxy Client API):{" "}
          <code>{endpoint.path}</code>
        </span>
      )}
    </div>
  );
}

function CopyableUrlRow({
  label,
  url,
  copyLabel,
}: {
  readonly label: string;
  readonly url: string;
  readonly copyLabel: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 text-xs">{url}</code>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={copyLabel}
          onClick={() => copyToClipboard(url)}
        >
          <CopyIcon aria-hidden className="size-4" />
        </Button>
        {isCopied ? <span className="text-xs text-muted-foreground">Copied</span> : null}
      </div>
    </div>
  );
}

function A2AEndpointRows({
  environmentId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  if (prepared === null) return null;
  const connection = { targetTag: prepared.target._tag, httpBaseUrl: prepared.httpBaseUrl };
  const endpointUrl = a2aEndpointUrl(connection, projectId);
  const agentCardUrl = a2aAgentCardUrl(connection, projectId);
  if (endpointUrl === null || agentCardUrl === null) return null;
  return (
    <div className="flex flex-col gap-3">
      <CopyableUrlRow label="A2A endpoint" url={endpointUrl} copyLabel="Copy A2A endpoint URL" />
      <CopyableUrlRow label="Agent Card" url={agentCardUrl} copyLabel="Copy Agent Card URL" />
    </div>
  );
}

function KeysList({
  environmentId,
  entry,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: FideClientProjectEntry;
  readonly canWrite: boolean;
}) {
  const runCreate = useAtomCommand(createClientKeyCommand, clientAccessCommandOptions);
  const runRevoke = useAtomCommand(revokeClientKeyCommand, clientAccessCommandOptions);
  const reload = useReloadList(environmentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ name: string; secret: string } | null>(null);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (name === "") return;
    setBusy(true);
    setError(null);
    const outcome = await runCreate({
      environmentId,
      input: { projectId: entry.projectId, name },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    form.reset();
    setRevealed({ name: outcome.value.key.name, secret: outcome.value.secret });
    reload();
  }

  async function revoke(keyId: string, name: string) {
    const confirmed = await requestConfirmDialog(
      `Revoke "${name}"? Apps using this key and any active streams minted by it stop working right away.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    setBusy(true);
    setError(null);
    const outcome = await runRevoke({
      environmentId,
      input: { projectId: entry.projectId, keyId },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setError(failureText(outcome));
      return;
    }
    reload();
  }

  return (
    <div className="flex flex-col gap-2">
      {entry.keys.length === 0 ? (
        <span className="text-xs text-muted-foreground">No keys yet.</span>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
          {entry.keys.map((key) => (
            <li key={key.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{key.name}</span>
              <code className="hidden text-xs text-muted-foreground sm:inline">{key.prefix}…</code>
              <span className="text-xs text-muted-foreground">
                {new Date(key.createdAt).toLocaleDateString()}
              </span>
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
      <form className="flex items-center gap-2" onSubmit={(event) => void create(event)}>
        <Input
          name="name"
          aria-label="Key name"
          placeholder="Key name"
          maxLength={100}
          required
          disabled={!canWrite || busy}
          className="min-w-0 flex-1 sm:max-w-64"
        />
        <Button type="submit" variant="outline" disabled={!canWrite || busy}>
          Create key
        </Button>
      </form>
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {revealed !== null ? (
        <RevealedKeyDialog {...revealed} onClose={() => setRevealed(null)} />
      ) : null}
    </div>
  );
}

function RevealedKeyDialog({
  name,
  secret,
  onClose,
}: {
  readonly name: string;
  readonly secret: string;
  readonly onClose: () => void;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Copy your new key</DialogTitle>
          <DialogDescription>
            This is the only time &quot;{name}&quot; is shown. Store it on your app&apos;s server
            (never in browser code); if you lose it, revoke it and create another.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <code className="block break-all rounded-md bg-muted px-3 py-2 text-xs">{secret}</code>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => copyToClipboard(secret)}>
            {isCopied ? "Copied" : "Copy key"}
          </Button>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
