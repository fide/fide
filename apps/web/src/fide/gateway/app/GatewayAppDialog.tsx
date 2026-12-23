import { AppOrigin } from "../CommunityCatalog";
import { useClientSettings } from "~/hooks/useSettings";
import { toastManager } from "~/components/ui/toast";
// Adapted from Executor's app-detail, app-overview and app-settings. See LICENSE.
import { useRef, useState, type ReactNode } from "react";
import {
  LayoutGridIcon,
  KeyRoundIcon,
  WrenchIcon,
  BookOpenIcon,
  WorkflowIcon,
  CalendarIcon,
  WebhookIcon,
  CodeIcon,
  PlusIcon,
  PackageIcon,
  SettingsIcon,
  ChevronRightIcon,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { Badge } from "~/components/ui/badge";
import { Input } from "~/components/ui/input";
import { Dialog } from "~/components/ui/dialog";
import { ToolDetailPopup } from "../../ToolDetailDialog";
import { DialogNavItem } from "../../DialogNavItem";
import { GatewayDialogHeading, GatewayDialogSidebar, ToolPicker } from "../GatewayDialogHeading";
import type { FideWorkspace } from "../../workspaceApi";
import { gatewayClient } from "../gatewayClient";
import {
  activatableVersion,
  appIssue,
  missingAppAccounts,
  formatGatewayErrorSummary,
  listAppAccountRequirements,
} from "../gatewayApps.logic";
import { GatewayAppIcon } from "../GatewayAppIcon";
import {
  isBuiltInFideApp,
  resolveAppIcon,
  type catalogIconsByPackage,
} from "../gatewayAppIcon.logic";
import type { GatewayResourceApp, GatewayResourceAccount } from "../gatewaySchemas";
import { ConnectAccountDialog } from "../GatewayAccountsTab";
import { collectConnectTargets } from "../gatewayAccounts.logic";
import { AppToolBrowser } from "./tools/app-tool-browser";
import { ToolBrowserLoading } from "./tools/tools";
import { AppSkills, appCatalog, EntryList, isMarkdown } from "./AppCatalog";
import { AppAction, useAppRefresh } from "./AppActions";
import { SourceEditor, type SourceGuard } from "./AppSourceEditor";
import { AppRecords, AppWorkflows, AppSchedules, AppWebhooks } from "./AppAutomation";
import { AppVersions } from "./AppVersions";
import { Empty, AppQuery } from "./AppRead";

const sections = {
  Overview: LayoutGridIcon,
  Accounts: KeyRoundIcon,
  Tools: WrenchIcon,
  Skills: BookOpenIcon,
  Runs: WorkflowIcon,
  Calls: CodeIcon,
  Workflows: WorkflowIcon,
  Schedules: CalendarIcon,
  Webhooks: WebhookIcon,
  Source: CodeIcon,
  Versions: PackageIcon,
  Settings: SettingsIcon,
};
export type AppSection = keyof typeof sections;

interface Props {
  workspace: FideWorkspace;
  entry: GatewayResourceApp;
  accounts: readonly GatewayResourceAccount[];
  accountEditor: ReactNode;
  personalEditor: ReactNode;
  apps: readonly GatewayResourceApp[];
  catalogIcons: ReturnType<typeof catalogIconsByPackage>;
  initialSection: AppSection;
  onSwitch: (id: string, section: AppSection) => void;
  description: string | null;
  audience: string;
  onClose: () => void;
  onAccess: () => void;
  onRemove: () => void;
  onActivate: (version: string) => void;
  activating: boolean;
  refresh: () => void;
}

function AppSettings({ workspace, entry, audience, onAccess, onRemove, refresh }: Props) {
  const { app, access } = entry;
  const [copyName, setCopyName] = useState(app.name + " copy");
  const [name, setName] = useState(app.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = access.canManage && !isBuiltInFideApp(app);
  const rename = async () => {
    if (!editable || saving || !name.trim()) return;
    setError(null);
    setSaving(true);
    const result = await gatewayClient.renameApp(workspace.publicId, app.id, name.trim());
    setSaving(false);
    if (!result.ok) setError(formatGatewayErrorSummary(result.error));
    else {
      setName(result.data.name);
      refresh();
    }
  };
  return (
    <div className="w-full space-y-4">
      <section aria-label="App name" className="overflow-hidden rounded-lg border">
        <div className="flex flex-wrap items-end justify-between gap-3 p-4">
          <div className="min-w-0 flex-1 basis-48">
            <h3 className="mb-2 text-sm font-medium">App name</h3>
            {editable ? (
              <Input
                aria-label="App name"
                value={name}
                disabled={saving}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
              />
            ) : (
              <p className="break-words text-sm text-muted-foreground">{app.name}</p>
            )}
          </div>
          {editable && (
            <Button
              size="sm"
              disabled={saving || !name.trim() || name.trim() === app.name}
              onClick={() => void rename()}
            >
              {saving ? "Saving…" : "Rename"}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="px-4 pb-3 text-destructive">
            {error}
          </p>
        )}
      </section>
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
        <div>
          <h3 className="font-medium">Workspace access</h3>
          <p className="text-muted-foreground">{audience}</p>
        </div>
        {access.canManage && (
          <Button size="sm" variant="outline" onClick={onAccess}>
            Manage access
          </Button>
        )}
      </section>
      {editable && (
        <section className="space-y-2 rounded-lg border p-4">
          <h3>Independent copy</h3>
          <div className="flex gap-2">
            <Input
              aria-label="Copy name"
              maxLength={120}
              value={copyName}
              onChange={(e) => setCopyName(e.target.value)}
            />
            <AppAction
              label="Copy app"
              disabled={!copyName.trim()}
              request={() => gatewayClient.copyApp(workspace.publicId, app.id, copyName.trim())}
              done={(copy) => {
                refresh();
                toastManager.add({ type: "success", title: `Created ${copy.name}` });
              }}
            />
          </div>
        </section>
      )}
      {app.copiedFrom && !isBuiltInFideApp(app) && (
        <section aria-label="Copied from" className="rounded-lg border p-4">
          <h3 className="text-sm font-medium">Copied from</h3>
          <AppOrigin origin={app.copiedFrom} />
          <p className="mt-3 text-xs text-muted-foreground">
            This app is an independent copy. Changes to the original do not update it.
          </p>
        </section>
      )}
      {editable && (
        <Button size="sm" variant="destructive-outline" onClick={onRemove}>
          Uninstall app
        </Button>
      )}
    </div>
  );
}

export function GatewayAppDialog(props: Props) {
  const {
    workspace,
    entry,
    onClose,
    catalogIcons,
    accounts,
    accountEditor,
    personalEditor,
    description,
    audience,
    onActivate,
    activating,
  } = props;
  const { app, access } = entry;
  const [selected, setSelected] = useState<AppSection>(props.initialSection);
  const [skill, setSkill] = useState<{ name: string; file?: string | undefined }>();
  const live = useAppRefresh();
  const [connecting, setConnecting] = useState(false);
  const [editor, setEditor] = useState<{ initialPath?: string; newSkill?: boolean }>();
  const defaultWrap = useClientSettings((settings) => settings.wordWrap);
  const [wrapOverride, setWrapOverride] = useState<boolean>();
  const wordWrap = wrapOverride ?? defaultWrap;
  const sourceGuard = useRef<SourceGuard>(null);
  const canLeave = async () => sourceGuard.current?.canLeave() ?? true;
  const selectSection = async (section: AppSection) => {
    if (section === selected && section === "Source") return;
    if (!(await canLeave())) return;
    setEditor(undefined);
    setSkill(undefined);
    setSelected(section);
  };
  const ref = { workspace: workspace.publicId, app: app.id };
  const next = app.hostDeployment !== undefined;
  const version = app.hostDeployment ?? app.activeVersion;
  const [catalog] = useState(() => appCatalog(workspace.publicId, app.id, version));
  const [sourceRevision, setSourceRevision] = useState(0);
  const refreshSource = (path: string) => {
    setEditor({ initialPath: path });
    setSourceRevision((n) => n + 1);
    props.refresh();
  };
  const builtIn = isBuiltInFideApp(app);
  const manage = access.canManage && !builtIn;

  const issue = appIssue(entry, accounts);
  const activatable = activatableVersion(app);

  const linked = accounts.filter((a) => entry.linkedAccounts.includes(a.account.id));
  const accountNames = [
    ...entry.appLinks.map((link) => link.label || link.provider),
    ...linked.map((a) => a.account.label || a.provider.definition.name),
  ];
  const summary = accountNames.length
    ? accountNames.join(", ")
    : listAppAccountRequirements(app).length
      ? "No accounts linked"
      : "No account needed";
  const missing = missingAppAccounts(entry, accounts);
  const setup = missing.length ? (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
      <p>Account needed · {missing.map((req) => req.providerName).join(", ")}</p>
      <Button size="sm" variant="outline" onClick={() => selectSection("Accounts")}>
        Review accounts
      </Button>
    </div>
  ) : null;
  const available = (Object.keys(sections) as AppSection[]).filter((key) => {
    if (key === "Runs" || key === "Calls") return next && access.canUse;
    if ((next || builtIn) && (key === "Workflows" || key === "Schedules" || key === "Webhooks"))
      return false;
    if (key === "Overview" || key === "Settings") return true;
    if (key === "Source") return manage;
    if (key === "Versions") return access.canManage;
    if (key === "Accounts") return access.canManage || access.canUse;
    return access.canUse;
  });
  const view = available.includes(selected) ? selected : "Overview";
  // A requirement for one account can't take another until that one is unlinked.
  const connectTargets = collectConnectTargets([entry]).filter((target) => {
    if (!(target.scope === "app" ? accountEditor : personalEditor)) return false;
    const requirements = listAppAccountRequirements(app).filter((r) => r.scope === target.scope);
    if (requirements.find((r) => r.requirement === target.requirement)?.cardinality !== "one")
      return true;
    if (target.scope === "app")
      return !entry.appLinks.some((link) => link.requirement === target.requirement);
    // Personal links name only their provider, so compare how many are linked with how many are needed.
    return (
      linked.filter((item) => item.account.provider === target.providerId).length <
      requirements.filter((r) => r.providerId === target.providerId).length
    );
  });
  const renderView = () => {
    switch (view) {
      case "Overview":
        return (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              {issue && <Badge variant="warning">{issue}</Badge>}
              <span className="text-xs text-muted-foreground">{audience}</span>
            </div>
            {description && <p className="wrap-anywhere text-muted-foreground">{description}</p>}
            {setup}
            {!version && <Empty>No active version.</Empty>}
            {access.canManage && activatable && (
              <Button disabled={activating} onClick={() => onActivate(activatable)}>
                Activate app
              </Button>
            )}
            <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              {(["Accounts", "Tools", "Skills", "Workflows"] as const)
                .filter((key) => available.includes(key) && (version || key === "Accounts"))
                .map((key) => {
                  const Icon = sections[key];
                  return (
                    <section
                      key={key}
                      aria-label={`App ${key} preview`}
                      className="flex h-52 min-w-0 flex-col overflow-hidden rounded-lg border bg-background p-4"
                    >
                      <button
                        type="button"
                        onClick={() => selectSection(key)}
                        className="mb-1 flex min-h-9 shrink-0 cursor-pointer items-center gap-2 border-b pb-3 text-sm font-medium hover:text-info"
                      >
                        <Icon aria-hidden className="size-4" />
                        {key}
                        <ChevronRightIcon className="ms-auto size-4" aria-hidden />
                      </button>
                      <div className="min-h-0 flex-1 overflow-auto">
                        {key === "Accounts" ? (
                          <p className="pt-2 text-sm wrap-anywhere">{summary}</p>
                        ) : key === "Tools" ? (
                          <AppQuery atom={catalog.tools}>
                            {(data) => <EntryList items={data.items} />}
                          </AppQuery>
                        ) : key === "Skills" ? (
                          <AppQuery atom={catalog.skills}>
                            {(data) => <EntryList items={data.skills} />}
                          </AppQuery>
                        ) : (
                          <AppQuery atom={catalog.workflows}>
                            {(data) =>
                              data.length ? (
                                <EntryList items={data} />
                              ) : (
                                <p className="pt-2 text-xs text-muted-foreground">
                                  No workflows defined in this version’s source.
                                </p>
                              )
                            }
                          </AppQuery>
                        )}
                      </div>
                    </section>
                  );
                })}
            </div>
          </div>
        );
      case "Settings":
        return <AppSettings {...props} />;
      case "Accounts":
        return (
          <div className="space-y-4">
            {personalEditor}
            {!accountEditor && !personalEditor && <Empty>{summary}</Empty>}
            {!accountEditor && personalEditor && entry.appLinks.length > 0 && (
              <p>
                Shared accounts ·{" "}
                {entry.appLinks.map((link) => link.label || link.provider).join(", ")}
              </p>
            )}
            {accountEditor}
          </div>
        );
      case "Source":
        return (
          <SourceEditor
            key={sourceRevision}
            appName={app.name}
            workspaceName={workspace.name}
            active={version}
            origin={app.copiedFrom}
            {...ref}
            {...editor}
            guard={sourceGuard}
            wordWrap={wordWrap}
            toggleWrap={() => setWrapOverride(!wordWrap)}
            refresh={refreshSource}
          />
        );
      case "Versions":
        return (
          <AppVersions
            {...ref}
            active={version}
            activate={activating || builtIn ? undefined : onActivate}
          />
        );
      default:
        if (!version) return <Empty>No active version.</Empty>;
    }
    switch (view) {
      case "Tools":
        if (setup) return setup;
        return (
          <AppQuery atom={catalog.tools} pending={<ToolBrowserLoading />}>
            {(index) => {
              if (index.version !== version)
                return (
                  <Empty>The active version changed. Reopen this app to refresh its tools.</Empty>
                );
              const labels = new Map([
                ...entry.appLinks.map(
                  (link) => [link.account, link.label || link.provider] as const,
                ),
                ...linked.map(
                  ({ account, provider }) =>
                    [account.id, account.label || provider.definition.name] as const,
                ),
              ]);
              const ids = new Set(
                [
                  ...Object.values(index.accounts.app),
                  ...Object.values(index.accounts.user ?? {}),
                ].flat(),
              );
              return (
                <AppToolBrowser
                  key={index.version}
                  {...ref}
                  catalog={index}
                  accounts={Array.from(ids, (id) => labels.get(id) ?? id)}
                />
              );
            }}
          </AppQuery>
        );
      case "Skills":
        return (
          <AppSkills
            {...ref}
            catalog={catalog}
            selected={skill?.name}
            file={skill?.file}
            onSelect={(name, file) => setSkill({ name, file })}
          />
        );
      case "Workflows":
        return <AppWorkflows version={version} {...ref} catalog={catalog} />;
      case "Schedules":
        return (
          <AppSchedules manage={manage} {...ref} revision={live.revision} saved={live.saved} />
        );
      case "Webhooks":
        return <AppWebhooks manage={manage} {...ref} revision={live.revision} saved={live.saved} />;
      case "Runs":
      case "Calls":
        return (
          <AppRecords
            {...ref}
            manage={manage}
            view={view}
            revision={live.revision}
            saved={live.saved}
          />
        );
    }
  };
  // Actions for the whole section. Those for one item stay beside it.
  const renderActions = () => {
    const openSource = (start?: typeof editor) => (
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setEditor(start);
          setSkill(undefined);
          setSelected("Source");
        }}
      >
        <CodeIcon aria-hidden />
        Edit in source
      </Button>
    );
    switch (view) {
      case "Accounts":
        return (
          connectTargets.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setConnecting(true)}>
              <PlusIcon aria-hidden />
              Connect new account
            </Button>
          )
        );
      case "Skills": {
        if (!manage || !version) return null;
        if (!skill)
          return (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setEditor({ newSkill: true });
                setSelected("Source");
              }}
            >
              <PlusIcon aria-hidden />
              Add skill
            </Button>
          );
        const file = skill.file ?? "SKILL.md";
        return isMarkdown(file) && openSource({ initialPath: `skills/${skill.name}/${file}` });
      }
      case "Workflows":
        return manage && openSource();
      case "Schedules":
      case "Webhooks":
      case "Runs":
      case "Calls":
        return (
          version && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={live.refresh}>
                Refresh
              </Button>
              {view === "Schedules" && manage && openSource()}
            </div>
          )
        );
      default:
        return null;
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open)
          void canLeave().then((allowed) => {
            if (allowed) onClose();
          });
      }}
    >
      <ToolDetailPopup>
        <div className="flex min-h-0 flex-1 flex-col bg-background text-sm md:flex-row">
          <GatewayDialogSidebar
            beforeLeaveWorkspace={canLeave}
            onClose={onClose}
            busy={activating}
            name="App"
          >
            <nav
              aria-label="App sections"
              className="flex flex-wrap gap-1 px-3 md:flex-col md:flex-nowrap"
            >
              {available.map((key) => {
                const Icon = sections[key];
                return (
                  <DialogNavItem
                    key={key}
                    active={view === key}
                    label={key}
                    icon={<Icon />}
                    onSelect={() => selectSection(key)}
                  />
                );
              })}
            </nav>
          </GatewayDialogSidebar>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <GatewayDialogHeading
              kind="App"
              picker={
                <ToolPicker
                  kind="app"
                  items={props.apps
                    .map(({ app }) => app)
                    .sort((a, b) => a.name.localeCompare(b.name))}
                  current={app}
                  renderIcon={(item) => (
                    <GatewayAppIcon source={resolveAppIcon(item, catalogIcons)} size="sm" />
                  )}
                  disabled={activating}
                  onSelect={async (item) => {
                    if (await canLeave()) props.onSwitch(item.id, view);
                  }}
                />
              }
              section={view}
              actions={renderActions()}
              detail={
                view === "Skills" && skill
                  ? { name: skill.name, onBack: () => setSkill(undefined) }
                  : undefined
              }
            />
            <div
              key={skill ? `skill:${skill.name}` : view}
              className={
                view === "Tools"
                  ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                  : view === "Source"
                    ? "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-4 md:px-6"
                    : "min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 md:px-8 md:pb-8"
              }
            >
              {renderView()}
            </div>
            {connecting && (
              <ConnectAccountDialog
                workspacePublicId={workspace.publicId}
                targets={connectTargets}
                blockedTargets={[]}
                onOpenChange={setConnecting}
                onConnected={props.refresh}
              />
            )}
          </div>
        </div>
      </ToolDetailPopup>
    </Dialog>
  );
}
