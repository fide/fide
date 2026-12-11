import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  config: { environment: { capabilities: { fideT3Import: true } } } as unknown,
  scopes: new Set<string>(),
  results: new Map<string, unknown>(),
  queried: [] as string[],
  add: vi.fn(),
  close: vi.fn(),
  open: vi.fn(),
}));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  executeAtomQuery: async (_registry: unknown, atom: { readonly kind: string }) => {
    mocks.queried.push(atom.kind);
    const result = mocks.results.get(atom.kind);
    return result instanceof Error
      ? { _tag: "Failure", cause: result }
      : { _tag: "Success", value: result };
  },
}));
vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: { get: () => mocks.config } }));
vi.mock("../state/server", () => ({ serverEnvironment: { configValueAtom: () => ({}) } }));
vi.mock("../state/session", () => ({
  readEnvironmentScope: (_environmentId: unknown, scope: string) => mocks.scopes.has(scope),
}));
vi.mock("../state/agentSessions", () => ({ agentSessionScan: () => ({ kind: "agents" }) }));
vi.mock("../components/ui/toast", () => ({
  toastManager: { add: mocks.add, close: mocks.close },
}));
vi.mock("./FideT3ImportCard", () => ({
  t3Available: () => ({ kind: "available" }),
  t3Scan: () => ({ kind: "scan" }),
}));
vi.mock("./importActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./importActions")>()),
  openFideImport: mocks.open,
}));

const { offerPreviousConversations } = await import("./offerPreviousConversations");

const environmentId = EnvironmentId.make("env");
const workspaceRoot = "/work/example";
const allScopes = [
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
];
const t3Scan = (eligible: number, root = workspaceRoot) => ({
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
      providerIds: [],
      missingPaths: [],
      active: 0,
      ambiguous: 0,
      alreadyImported: 0,
    },
  ],
});
const agentScan = (path = workspaceRoot) => ({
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

describe("offerPreviousConversations", () => {
  beforeEach(() => {
    mocks.config = { environment: { capabilities: { fideT3Import: true } } };
    mocks.scopes = new Set<string>(allScopes);
    mocks.results = new Map<string, unknown>([
      ["available", true],
      ["scan", t3Scan(2)],
      ["agents", agentScan()],
    ]);
    mocks.queried = [];
    mocks.add.mockReset().mockReturnValue("toast");
    mocks.close.mockReset();
    mocks.open.mockReset().mockReturnValue(true);
  });

  it("offers T3 Code history without reading agent transcripts, and imports nothing until Review", async () => {
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.queried).toEqual(["available", "scan"]);
    expect(mocks.open).not.toHaveBeenCalled();
    const toast = mocks.add.mock.calls[0]![0];
    expect(toast.title).toBe("Previous conversations found");
    expect(toast.description).toContain("2 T3 Code conversations");

    toast.actionProps.onClick();
    expect(mocks.close).toHaveBeenCalledWith("toast");
    expect(mocks.open).toHaveBeenCalledWith({ environmentId, workspaceRoot, source: "choose" });
  });

  it("dismisses on No thanks without opening the picker", async () => {
    await offerPreviousConversations({ environmentId, workspaceRoot });
    mocks.add.mock.calls[0]![0].data.secondaryActionProps.onClick();
    expect(mocks.close).toHaveBeenCalledWith("toast");
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("falls back to agent history when T3 Code has nothing for the folder", async () => {
    mocks.results.set("scan", t3Scan(4, "/work/other"));
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.queried).toEqual(["available", "scan", "agents"]);
    expect(mocks.add.mock.calls[0]![0].description).toContain("recent Codex history");
  });

  it("checks agent history alone when the environment has no T3 Code import", async () => {
    mocks.config = { environment: { capabilities: {} } };
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.queried).toEqual(["agents"]);
    expect(mocks.add).toHaveBeenCalledOnce();

    mocks.queried = [];
    mocks.add.mockClear();
    mocks.config = { environment: { capabilities: { fideT3Import: true } } };
    mocks.results.set("available", false);
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.queried).toEqual(["available", "agents"]);
  });

  it("offers nothing for unrelated paths or failed scans", async () => {
    mocks.results.set("scan", t3Scan(4, "/work/other"));
    mocks.results.set("agents", agentScan("/work/example/app"));
    await offerPreviousConversations({ environmentId, workspaceRoot });
    mocks.results.set("scan", new Error("locked"));
    mocks.results.set("agents", new Error("read-projects"));
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("reads nothing without the scopes Review would need", async () => {
    mocks.scopes = new Set<string>([AuthOrchestrationReadScope]);
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.queried).toEqual([]);

    // Agent history alone needs read and operate, not T3 Code's administrator scopes.
    mocks.scopes = new Set<string>([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.queried).toEqual(["agents"]);
  });

  it("shows one offer when the same folder is added again before the first settles", async () => {
    await Promise.all([
      offerPreviousConversations({ environmentId, workspaceRoot }),
      offerPreviousConversations({ environmentId, workspaceRoot: `${workspaceRoot}/` }),
    ]);
    expect(mocks.add).toHaveBeenCalledOnce();

    // A later add of a removed and re-added project may offer again.
    await offerPreviousConversations({ environmentId, workspaceRoot });
    expect(mocks.add).toHaveBeenCalledTimes(2);
  });
});
