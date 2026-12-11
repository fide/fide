import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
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

// One offer per folder at a time, even if the folder is added twice before the first offer settles.
const offering = new Set<string>();

// Matches the scopes the server checks for each scan and for the import Review leads to.
function canOfferT3(environmentId: EnvironmentId): boolean {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  return (
    config?.environment.capabilities.fideT3Import === true &&
    [
      AuthAccessWriteScope,
      AuthFilesystemReadScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
    ].every((scope) => readEnvironmentScope(environmentId, scope))
  );
}

function canOfferAgentHistory(environmentId: EnvironmentId): boolean {
  return (
    readEnvironmentScope(environmentId, AuthOrchestrationReadScope) &&
    readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
  );
}

async function findT3Threads(environmentId: EnvironmentId, workspaceRoot: string) {
  const available = await executeAtomQuery(
    appAtomRegistry,
    t3Available({ environmentId, input: {} }),
  );
  if (available._tag !== "Success" || !available.value) return 0;
  const scan = await executeAtomQuery(appAtomRegistry, t3Scan({ environmentId, input: {} }), {
    refresh: true,
  });
  return scan._tag === "Success" ? t3ThreadsForFolder(scan.value, workspaceRoot) : 0;
}

async function findAgentSources(environmentId: EnvironmentId, workspaceRoot: string) {
  // A scan cached before the add still counts this folder's transcripts; matching is by path.
  const scan = await executeAtomQuery(
    appAtomRegistry,
    agentSessionScan({ environmentId, input: {} }),
  );
  return scan._tag === "Success"
    ? agentSourcesForFolder(scan.value, workspaceRoot, Date.parse(scan.value.scannedAt))
    : [];
}

function showOffer(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  found: PreviousConversations,
) {
  const id = toastManager.add({
    type: "info",
    title: "Previous conversations found",
    description: describePreviousConversations(found),
    // Stays until the user answers; nothing is imported without Review and confirmation.
    timeout: 0,
    actionProps: {
      children: "Review",
      onClick: () => {
        if (openFideImport({ environmentId, workspaceRoot, source: "choose" }))
          toastManager.close(id);
      },
    },
    data: {
      secondaryActionProps: {
        children: "No thanks",
        onClick: () => toastManager.close(id),
      },
    },
  });
}

// Prefer organized history. Only read the more expensive agent transcripts
// if the folder has no eligible T3 threads.
export async function offerPreviousConversations(input: {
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
    if (found && (t3Threads > 0 ? canOfferT3(environmentId) : canOfferAgentHistory(environmentId)))
      showOffer(environmentId, workspaceRoot, found);
  } finally {
    offering.delete(key);
  }
}
