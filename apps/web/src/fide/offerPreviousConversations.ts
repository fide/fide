import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AgentSessionScanResult,
  type AuthEnvironmentScope,
  type EnvironmentId,
  type FideT3ImportScanResult,
} from "@t3tools/contracts";

import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { agentSessionScan } from "~/state/agentSessions";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";

import { t3Available, t3Scan } from "./FideT3ImportCard";
import { openFideImport } from "./importActions";
import {
  agentSourcesForFolder,
  describePreviousConversations,
  previousConversations,
  t3ThreadsForFolder,
  type PreviousConversations,
} from "./previousConversations";

export interface OfferPreviousConversationsDeps {
  readonly hasT3ImportCapability: (environmentId: EnvironmentId) => boolean;
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  readonly checkT3Available: (environmentId: EnvironmentId) => Promise<boolean>;
  readonly scanT3: (environmentId: EnvironmentId) => Promise<FideT3ImportScanResult>;
  readonly scanAgents: (environmentId: EnvironmentId) => Promise<AgentSessionScanResult | null>;
  readonly openImport: (input: {
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
    readonly source: "choose";
  }) => boolean;
  readonly addToast: (options: Parameters<typeof toastManager.add>[0]) => string;
  readonly closeToast: (id: string) => void;
}

const liveDeps: OfferPreviousConversationsDeps = {
  hasT3ImportCapability: (environmentId) =>
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .fideT3Import === true,
  hasScope: readEnvironmentScope,
  checkT3Available: async (environmentId) => {
    const available = await executeAtomQuery(
      appAtomRegistry,
      t3Available({ environmentId, input: {} }),
    );
    return available._tag === "Success" && Boolean(available.value);
  },
  scanT3: async (environmentId) => {
    const scan = await executeAtomQuery(appAtomRegistry, t3Scan({ environmentId, input: {} }), {
      refresh: true,
    });
    return scan._tag === "Success" ? scan.value : null;
  },
  scanAgents: async (environmentId) => {
    // A scan cached before the add still counts this folder's transcripts; matching is by path.
    const scan = await executeAtomQuery(
      appAtomRegistry,
      agentSessionScan({ environmentId, input: {} }),
    );
    return scan._tag === "Success" ? scan.value : null;
  },
  openImport: openFideImport,
  addToast: (options) => toastManager.add(options),
  closeToast: (id) => toastManager.close(id),
};

export function createOfferPreviousConversations(deps: OfferPreviousConversationsDeps) {
  // One offer per folder at a time, even if the folder is added twice before the first offer settles.
  const offering = new Set<string>();

  // Matches the scopes the server checks for each scan and for the import Review leads to.
  function canOfferT3(environmentId: EnvironmentId): boolean {
    return (
      deps.hasT3ImportCapability(environmentId) &&
      [
        AuthAccessWriteScope,
        AuthFilesystemReadScope,
        AuthOrchestrationReadScope,
        AuthOrchestrationOperateScope,
      ].every((scope) => deps.hasScope(environmentId, scope))
    );
  }

  function canOfferAgentHistory(environmentId: EnvironmentId): boolean {
    return (
      deps.hasScope(environmentId, AuthOrchestrationReadScope) &&
      deps.hasScope(environmentId, AuthOrchestrationOperateScope)
    );
  }

  async function findT3Threads(environmentId: EnvironmentId, workspaceRoot: string) {
    if (!(await deps.checkT3Available(environmentId))) return 0;
    const scan = await deps.scanT3(environmentId);
    return scan ? t3ThreadsForFolder(scan, workspaceRoot) : 0;
  }

  async function findAgentSources(environmentId: EnvironmentId, workspaceRoot: string) {
    const scan = await deps.scanAgents(environmentId);
    return scan ? agentSourcesForFolder(scan, workspaceRoot, Date.parse(scan.scannedAt)) : [];
  }

  function showOffer(
    environmentId: EnvironmentId,
    workspaceRoot: string,
    found: PreviousConversations,
  ) {
    const id = deps.addToast({
      type: "info",
      title: "Previous threads found",
      description: describePreviousConversations(found),
      // Stays until the user answers; nothing is imported without Review and confirmation.
      timeout: 0,
      actionProps: {
        children: "Review",
        onClick: () => {
          if (deps.openImport({ environmentId, workspaceRoot, source: "choose" }))
            deps.closeToast(id);
        },
      },
      data: {
        secondaryActionProps: {
          children: "No thanks",
          onClick: () => deps.closeToast(id),
        },
      },
    });
  }

  // Prefer organized history. Only read the more expensive agent transcripts
  // if the folder has no eligible T3 threads.
  return async function offerPreviousConversations(input: {
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
  }): Promise<void> {
    const { environmentId, workspaceRoot } = input;
    const key = `${environmentId}\0${normalizeProjectPathForComparison(workspaceRoot)}`;
    if (offering.has(key)) return;
    const t3 = canOfferT3(environmentId);
    const agents = canOfferAgentHistory(environmentId);
    if (!t3 && !agents) return;
    offering.add(key);
    try {
      const t3Threads = t3 ? await findT3Threads(environmentId, workspaceRoot) : 0;
      const agentSources =
        t3Threads === 0 && agents ? await findAgentSources(environmentId, workspaceRoot) : [];
      const found = previousConversations({ t3Threads, agentSources });
      if (
        found &&
        (t3Threads > 0 ? canOfferT3(environmentId) : canOfferAgentHistory(environmentId))
      )
        showOffer(environmentId, workspaceRoot, found);
    } finally {
      offering.delete(key);
    }
  };
}

export const offerPreviousConversations = createOfferPreviousConversations(liveDeps);
