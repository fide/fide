import { Link } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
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
  const gt = useGT();
  const id = workspace.publicId;
  const queries = useGatewayAtoms();
  const directory = useGatewayQuery(id, queries.gatewayDirectoryAtom(id));
  const connections = useGatewayQuery(id, queries.gatewayConnectionsAtom(id));
  const resources = directory.data?.resources;
  const accounts = resources && classifyGatewayAccounts(resources);
  const directoryStatus = directory.loading ? gt`Loading…` : gt`Unavailable`;
  const rows = {
    Apps: {
      icon: BlocksIcon,
      label: gt`Apps`,
      count: resources ? gt`${{ count: resources.apps.length }} installed` : directoryStatus,
    },
    Accounts: {
      icon: KeyRoundIcon,
      label: gt`Accounts`,
      count: accounts
        ? gt`${{ personal: accounts.personal.length }} personal · ${{ shared: accounts.appLinked.length }} shared`
        : directoryStatus,
    },
    Connections: {
      icon: Link2Icon,
      label: gt`Connections`,
      count: connections.data
        ? gt`${{ count: connections.data.connections.length }} active`
        : connections.loading
          ? gt`Loading…`
          : gt`Unavailable`,
    },
  };
  return (
    <SettingsSection title={gt`Tools`}>
      <p className="py-4 text-sm text-muted-foreground">
        <T>
          Manage apps, accounts and connections for <Var>{workspace.name}</Var> in Settings → Tools.
        </T>
      </p>
      {gatewayTabs.map((tab) => {
        const { icon: Icon, label, count } = rows[tab];
        return (
          <Link
            key={tab}
            to="/settings/tools"
            hash={gatewayTabHash(tab)}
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
