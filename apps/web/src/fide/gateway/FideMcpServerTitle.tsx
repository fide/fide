import { useNavigate } from "@tanstack/react-router";
import type {
  AgentMcpServer,
  McpServerConfig,
  McpServerTransport,
} from "@t3tools/contracts/agentTools";
import { ChevronRightIcon } from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { AppRouteModalClose } from "~/components/AppRouteModal";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogTitle } from "~/components/ui/dialog";
import { ToolDetailPopup } from "../ToolDetailDialog";
import { ToolsLoading } from "../ToolsLoading";
import { useFideCloud } from "../useFideCloud";
import { GatewayAppIcon } from "./GatewayAppIcon";
import { refreshGatewayWorkspace, useGatewayAtoms, useGatewayQuery } from "./gatewayQueries";
import { connectionHash, gatewayTabHash } from "./gatewayTabs";
import { matchConnectionServer } from "./manageProjects.logic";
import { maskSecrets } from "./maskSecrets";
import { mcpAppUrl, mcpToolsEndpoint } from "./mcpToolsEndpoint";

const McpServerTools = lazy(() => import("./McpServerTools"));
const ImportMcpDialog = lazy(() =>
  import("./ImportMcpDialog").then((module) => ({ default: module.ImportMcpDialog })),
);

declare module "@tanstack/react-router" {
  interface HistoryState {
    fideConnectionFromMcp?: boolean;
    /** Opens this app when the Apps tab loads. */
    fideOpenApp?: { workspace: string; id: string };
  }
}

interface DetailsProps {
  name: string;
  icon: ReactNode;
  /** Absent when T3 can't run the server. */
  transport: McpServerTransport | undefined;
  /** Its address or command. Absent for the SSE servers T3 doesn't support. */
  summary: string | undefined;
  /** T3 holds or needs a sign-in the browser can't use. */
  signIn: boolean;
  /** Fide's own gateway, which already serves apps. */
  fide?: boolean;
  /** More rows for the details, as `McpServerField`s. */
  fields?: ReactNode;
  renderControls?: ((close: () => void) => ReactNode) | undefined;
  /** The row's own title, under the button that opens the dialog. */
  children: ReactNode;
}

interface Props extends Omit<DetailsProps, "transport" | "fields" | "renderControls"> {
  config: McpServerConfig | undefined;
  scope: string;
  status: ReactNode;
  controls: ReactNode;
  onEdit: (() => void) | undefined;
}

export function McpServerField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-1.5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

function ServerAddress({ text }: { text: string }) {
  const [shown, setShown] = useState(false);
  const masked = maskSecrets(text);
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="min-w-0 font-mono text-xs leading-5">{shown ? text : masked}</span>
      {masked !== text && (
        <Button
          size="xs"
          variant="ghost"
          aria-label={shown ? "Hide secret values" : "Show secret values"}
          onClick={() => setShown(!shown)}
        >
          {shown ? "Hide" : "Show"}
        </Button>
      )}
    </div>
  );
}

export function AgentServerFields({ server }: { readonly server: AgentMcpServer }) {
  return (
    <>
      <McpServerField label="Found in">
        <ul className="space-y-3">
          {server.sources.map((source) => (
            <li key={JSON.stringify([source.driver, source.file, source.project])}>
              <span className="flex items-center gap-1.5">
                <ProviderInstanceIcon
                  driverKind={source.driver}
                  displayName={source.agent}
                  badgeContent="none"
                  iconClassName="size-3.5"
                />
                {source.agent}
                {source.disabled && (
                  <span className="text-xs text-muted-foreground">Turned off there</span>
                )}
              </span>
              {source.project && <span className="mt-1 block">Only in {source.project}</span>}
              <span className="mt-1 block font-mono text-xs text-muted-foreground">
                {source.file}
              </span>
            </li>
          ))}
        </ul>
      </McpServerField>
      {server.valuesToEnter.length > 0 && (
        <McpServerField label="Enter again when adding">
          <span className="font-mono text-xs">{server.valuesToEnter.join(", ")}</span>
        </McpServerField>
      )}
      {server.dropped.length > 0 && (
        <McpServerField label="Not copied when adding">{server.dropped.join(", ")}</McpServerField>
      )}
    </>
  );
}

/** Makes its row clickable. Place it in a `relative isolate` row with the row's controls above it. */
export function McpServerDetails({
  name,
  icon,
  transport,
  summary,
  signIn,
  fide = false,
  fields,
  renderControls,
  children,
}: DetailsProps) {
  const [open, setOpen] = useState(false);
  const [making, setMaking] = useState(false);
  const { workspace, session } = useFideCloud();
  const navigate = useNavigate();
  const endpoint = signIn ? null : mcpToolsEndpoint(transport);
  const appUrl = workspace && session.id && !fide ? mcpAppUrl(transport) : null;
  return (
    <>
      {children}
      <button
        type="button"
        aria-label={`View MCP server ${name}`}
        className="absolute inset-0 cursor-pointer rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => setOpen(true)}
      >
        <ChevronRightIcon
          className="absolute top-1/2 right-4 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <ToolDetailPopup compact={!endpoint}>
            <div className="flex min-h-0 flex-1 flex-col bg-background text-sm">
              <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 ps-5 pe-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {icon}
                  <DialogTitle className="min-w-0">
                    <span className="block truncate text-base">{name}</span>
                  </DialogTitle>
                </div>
                <DialogDescription className="sr-only">
                  {endpoint ? "MCP server details and tools" : "MCP server details"}
                </DialogDescription>
                {(renderControls || appUrl) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {renderControls?.(() => setOpen(false))}
                    {appUrl && (
                      <Button
                        size="sm"
                        onClick={() => {
                          setOpen(false);
                          setMaking(true);
                        }}
                      >
                        Make it an app
                      </Button>
                    )}
                  </div>
                )}
                <AppRouteModalClose />
              </header>
              <dl
                className={
                  endpoint
                    ? "max-h-2/5 shrink-0 overflow-y-auto overscroll-contain border-b px-5 py-3"
                    : "min-h-0 overflow-y-auto overscroll-contain px-5 py-3"
                }
              >
                <McpServerField label={transport?.type === "stdio" ? "Command" : "Address"}>
                  {summary === undefined ? "SSE transport" : <ServerAddress text={summary} />}
                </McpServerField>
                {fields}
                {!endpoint && (
                  <McpServerField label="Tools">
                    {appUrl
                      ? "Can’t be listed here. Make it an app to see and run its tools in Fide."
                      : transport?.type === "stdio"
                        ? "Can’t be listed here, because this server runs as a command on the environment."
                        : "This server’s tools can’t be listed here."}
                  </McpServerField>
                )}
              </dl>
              {endpoint && (
                <Suspense fallback={<ToolsLoading label="Loading tools" />}>
                  <McpServerTools key={JSON.stringify(endpoint)} endpoint={endpoint} />
                </Suspense>
              )}
            </div>
          </ToolDetailPopup>
        </Dialog>
      )}
      {making && workspace && appUrl && (
        <Suspense fallback={null}>
          <ImportMcpDialog
            workspace={workspace}
            initial={{ name, url: appUrl }}
            onClose={() => setMaking(false)}
            onImported={({ id }) => {
              refreshGatewayWorkspace(workspace.publicId);
              void navigate({
                hash: gatewayTabHash("Apps"),
                state: { fideOpenApp: { workspace: workspace.publicId, id } },
                search: true,
                resetScroll: false,
                hashScrollIntoView: false,
              });
            }}
          />
        </Suspense>
      )}
    </>
  );
}

function ServerDetails({
  config,
  scope,
  status,
  controls,
  onEdit,
  connection,
  ...props
}: Props & { connection?: { open: () => void } }) {
  return (
    <McpServerDetails
      {...props}
      transport={config?.transport}
      fide={connection !== undefined || props.name.startsWith("fide-")}
      fields={
        <>
          <McpServerField label="Used in">{scope}</McpServerField>
          <McpServerField label="Status">
            <span className="flex flex-wrap items-center gap-2">{status}</span>
          </McpServerField>
        </>
      }
      renderControls={
        controls || onEdit || connection
          ? (close) => (
              <>
                {controls}
                {onEdit && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      close();
                      onEdit();
                    }}
                  >
                    Edit server
                  </Button>
                )}
                {connection && (
                  <Button
                    size="sm"
                    onClick={() => {
                      close();
                      connection.open();
                    }}
                  >
                    Manage workspace server
                  </Button>
                )}
              </>
            )
          : undefined
      }
    />
  );
}

export function FideMcpServerTitle(props: Props) {
  const { workspace, session } = useFideCloud();
  if (
    !workspace ||
    !session.id ||
    !props.name.startsWith("fide-") ||
    props.config?.transport.type !== "http"
  )
    return <ServerDetails {...props} />;
  return <WorkspaceServer {...props} workspace={workspace.publicId} />;
}

function WorkspaceServer({ workspace, ...props }: Props & { workspace: string }) {
  const { name, config } = props;
  const atoms = useGatewayAtoms();
  const clients = useGatewayQuery(workspace, atoms.gatewayConnectedClientsAtom(workspace));
  const connections = useGatewayQuery(workspace, atoms.mcpConnectionsAtom(workspace));
  const navigate = useNavigate();
  const match =
    clients.data &&
    config &&
    matchConnectionServer(
      workspace,
      clients.data.gatewayOrigin,
      connections.data ?? [],
      name,
      config,
    );
  if (!match) return <ServerDetails {...props} />;
  return (
    <ServerDetails
      {...props}
      name={match.name}
      icon={<GatewayAppIcon source={{ kind: "fide" }} size="sm" />}
      connection={{
        open: () =>
          void navigate({
            hash: connectionHash(workspace, match.id),
            state: { fideConnectionFromMcp: true },
            search: true,
            resetScroll: false,
            hashScrollIntoView: false,
          }),
      }}
    >
      <GatewayAppIcon source={{ kind: "fide" }} size="sm" />
      <span
        className={
          config.enabled
            ? "truncate text-sm font-medium"
            : "truncate text-sm font-medium text-muted-foreground"
        }
      >
        {match.name}
      </span>
    </ServerDetails>
  );
}
