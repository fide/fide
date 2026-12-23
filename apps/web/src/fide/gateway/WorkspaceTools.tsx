import { Link } from "@tanstack/react-router";
import { BlocksIcon, ChevronRightIcon, KeyRoundIcon, Link2Icon } from "lucide-react";
import { SettingsSection } from "../WorkspaceLayout";
import type { FideWorkspace } from "../workspaceApi";
import { classifyGatewayAccounts } from "./gatewayAccounts.logic";
import { useGatewayAtoms, useGatewayQuery } from "./gatewayQueries";
import { gatewayTabHash, gatewayTabs } from "./gatewayTabs";

export default function WorkspaceTools({
  workspace,
  onClose,
}: {
  readonly workspace: FideWorkspace;
  readonly onClose: () => void;
}) {
  const id = workspace.publicId;
  const queries = useGatewayAtoms();
  const directory = useGatewayQuery(id, queries.gatewayDirectoryAtom(id));
  const connections = useGatewayQuery(id, queries.gatewayConnectionsAtom(id));
  const resources = directory.data?.resources;
  const accounts = resources && classifyGatewayAccounts(resources);
  const directoryStatus = directory.loading ? "Loading…" : "Unavailable";
  const rows = {
    Apps: {
      icon: BlocksIcon,
      label: "Apps",
      count: resources ? `${resources.apps.length} installed` : directoryStatus,
    },
    Accounts: {
      icon: KeyRoundIcon,
      label: "Accounts",
      count: accounts
        ? `${accounts.personal.length} personal · ${accounts.appLinked.length} shared`
        : directoryStatus,
    },
    Servers: {
      icon: Link2Icon,
      label: "Workspace servers",
      count: connections.data
        ? `${connections.data.connections.length + 1} servers`
        : connections.loading
          ? "Loading…"
          : "Unavailable",
    },
  };
  return (
    <SettingsSection title="Tools">
      <p className="py-4 text-sm text-muted-foreground">
        Manage apps, accounts and workspace servers for {workspace.name} in Settings → Tools.
      </p>
      {([...gatewayTabs, "Servers"] as const).map((tab) => {
        const { icon: Icon, label, count } = rows[tab];
        return (
          <Link
            key={tab}
            to="/settings/tools"
            hash={tab === "Servers" ? "" : gatewayTabHash(tab)}
            onClick={onClose}
            className="flex flex-wrap items-center gap-3 px-2 py-4 hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="flex size-8 items-center justify-center rounded-lg border border-foreground/10 text-muted-foreground">
              <Icon className="size-4" aria-hidden />
            </span>
            <span className="font-medium">{label}</span>
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">{count}</span>
            <ChevronRightIcon className="size-4 text-muted-foreground rtl:rotate-180" aria-hidden />
          </Link>
        );
      })}
    </SettingsSection>
  );
}
