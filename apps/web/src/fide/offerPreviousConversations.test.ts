import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  type AgentSessionScanResult,
  type AuthEnvironmentScope,
  type FideT3ImportScanResult,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createOfferPreviousConversations,
  type OfferPreviousConversationsDeps,
} from "./offerPreviousConversations";

const environmentId = EnvironmentId.make("env");
const workspaceRoot = "/work/example";
const allScopes: ReadonlyArray<AuthEnvironmentScope> = [
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
];

const t3Scan = (eligible: number, root = workspaceRoot): NonNullable<FideT3ImportScanResult> => ({
  settings: null,
  settingsError: null,
  projects: [
    {
      sourceProjectId: ProjectId.make("source"),
      title: "Example",
      revision: "r",
      workspaceRoot: root,
      groups: [],
      eligible,
      unavailable: 0,
      worktrees: 0,
      missingPaths: [],
      active: 0,
      ambiguous: 0,
      alreadyImported: 0,
      updated: 0,
      restorable: 0,
      deleted: 0,
      continued: 0,
    },
  ],
});

const agentScan = (path = workspaceRoot): AgentSessionScanResult => ({
  candidates: [
    {
      path,
      title: "example",
      sources: ["codex"],
      threadCount: 1,
      lastActiveAt: "2026-12-11T12:00:00.000Z",
      alreadyImported: true,
    },
  ],
  scannedAt: "2026-12-11T12:00:00.000Z",
});

function setup(
  overrides: {
    readonly fideT3Import?: boolean;
    readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
    readonly available?: boolean;
    readonly t3?: FideT3ImportScanResult;
    readonly agents?: AgentSessionScanResult | null;
  } = {},
) {
  let fideT3Import = overrides.fideT3Import ?? true;
  let scopes = new Set<AuthEnvironmentScope>(overrides.scopes ?? allScopes);
  let available = overrides.available ?? true;
  let t3: FideT3ImportScanResult = overrides.t3 === undefined ? t3Scan(2) : overrides.t3;
  let agents: AgentSessionScanResult | null =
    overrides.agents === undefined ? agentScan() : overrides.agents;
  const queried: string[] = [];
  const toasts: Array<Parameters<OfferPreviousConversationsDeps["addToast"]>[0]> = [];
  const closeToast = vi.fn();
  const openImport = vi.fn(() => true);

  const offer = createOfferPreviousConversations({
    hasT3ImportCapability: () => fideT3Import,
    hasScope: (_environmentId, scope) => scopes.has(scope),
    checkT3Available: async () => {
      queried.push("available");
      return available;
    },
    scanT3: async () => {
      queried.push("scan");
      return t3;
    },
    scanAgents: async () => {
      queried.push("agents");
      return agents;
    },
    openImport,
    addToast: (options) => {
      toasts.push(options);
      return "toast";
    },
    closeToast,
  });

  return {
    offer,
    queried,
    toasts,
    closeToast,
    openImport,
    setFideT3Import: (value: boolean) => {
      fideT3Import = value;
    },
    setScopes: (value: ReadonlyArray<AuthEnvironmentScope>) => {
      scopes = new Set(value);
    },
    setAvailable: (value: boolean) => {
      available = value;
    },
    setT3: (value: FideT3ImportScanResult) => {
      t3 = value;
    },
    setAgents: (value: AgentSessionScanResult | null) => {
      agents = value;
    },
  };
}

describe("offerPreviousConversations", () => {
  it("offers T3 Code history without reading agent transcripts, and imports nothing until Review", async () => {
    const harness = setup();
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.queried).toEqual(["available", "scan"]);
    expect(harness.openImport).not.toHaveBeenCalled();
    const toast = harness.toasts[0]!;
    expect(toast.title).toBe("Previous threads found");
    expect(toast.description).toContain("2 T3 Code threads");

    toast.actionProps?.onClick?.({} as never);
    expect(harness.closeToast).toHaveBeenCalledWith("toast");
    expect(harness.openImport).toHaveBeenCalledWith({
      environmentId,
      workspaceRoot,
      source: "choose",
    });
  });

  it("dismisses on No thanks without opening the picker", async () => {
    const harness = setup();
    await harness.offer({ environmentId, workspaceRoot });
    const secondary = (
      harness.toasts[0]?.data as
        | { readonly secondaryActionProps?: { readonly onClick?: () => void } }
        | undefined
    )?.secondaryActionProps;
    secondary?.onClick?.();
    expect(harness.closeToast).toHaveBeenCalledWith("toast");
    expect(harness.openImport).not.toHaveBeenCalled();
  });

  it("falls back to agent history when T3 Code has nothing for the folder", async () => {
    const harness = setup({ t3: t3Scan(4, "/work/other") });
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.queried).toEqual(["available", "scan", "agents"]);
    expect(harness.toasts[0]?.description).toContain("recent Codex history");
  });

  it("checks agent history alone when the environment has no T3 Code import", async () => {
    const harness = setup({ fideT3Import: false });
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.queried).toEqual(["agents"]);
    expect(harness.toasts).toHaveLength(1);

    harness.queried.length = 0;
    harness.toasts.length = 0;
    harness.setFideT3Import(true);
    harness.setAvailable(false);
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.queried).toEqual(["available", "agents"]);
  });

  it("offers nothing for unrelated paths or failed scans", async () => {
    const harness = setup({
      t3: t3Scan(4, "/work/other"),
      agents: agentScan("/work/example/app"),
    });
    await harness.offer({ environmentId, workspaceRoot });
    harness.setT3(null);
    harness.setAgents(null);
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.toasts).toHaveLength(0);
  });

  it("reads nothing without the scopes Review would need", async () => {
    const harness = setup({ scopes: [AuthOrchestrationReadScope] });
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.queried).toEqual([]);

    // Agent history alone needs read and operate, not T3 Code's administrator scopes.
    harness.setScopes([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.queried).toEqual(["agents"]);
  });

  it("shows one offer when the same folder is added again before the first settles", async () => {
    const harness = setup();
    await Promise.all([
      harness.offer({ environmentId, workspaceRoot }),
      harness.offer({ environmentId, workspaceRoot: `${workspaceRoot}/` }),
    ]);
    expect(harness.toasts).toHaveLength(1);

    // A later add of a removed and re-added project may offer again.
    await harness.offer({ environmentId, workspaceRoot });
    expect(harness.toasts).toHaveLength(2);
  });
});
