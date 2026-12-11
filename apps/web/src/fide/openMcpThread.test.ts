import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { openMcpThreadViaLink } from "./openMcpThread";

const mocks = vi.hoisted(() => ({ read: vi.fn(), query: vi.fn(), linked: vi.fn() }));
vi.mock("../state/environments", () => ({ readEnvironment: mocks.read }));
vi.mock("../state/peerLinks", () => ({
  offersLinkedEnvironmentsAtom: () => true,
  peerLinkEnvironment: { names: () => ({}) },
}));
vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: { get: () => true } }));
vi.mock("../lib/sideChatPane", () => ({ openLinkedThreadRead: mocks.linked }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ executeAtomQuery: mocks.query }));
const current = { environmentId: EnvironmentId.make("one"), threadId: ThreadId.make("same") };
const other = { ...current, environmentId: EnvironmentId.make("two") };
const navigate = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  mocks.read.mockReturnValue(null);
  mocks.query.mockResolvedValue({
    _tag: "Success",
    value: { links: [{ environmentId: other.environmentId, label: "Remote" }] },
  });
});
it("uses direct navigation for current and connected destinations", async () => {
  expect(await openMcpThreadViaLink(current, current, navigate)).toBe(false);
  mocks.read.mockReturnValue({ connection: { phase: "connected" } });
  expect(await openMcpThreadViaLink(current, other, navigate)).toBe(false);
  expect(mocks.query).not.toHaveBeenCalled();
});
it("reads a linked thread through the source even with identical thread IDs", async () => {
  expect(await openMcpThreadViaLink(current, other, navigate)).toBe(true);
  expect(mocks.linked).toHaveBeenCalledWith(
    expect.objectContaining({
      target: { ...other, viaEnvironmentId: current.environmentId, label: "Remote", title: null },
    }),
  );
});
it("refuses unknown destinations and failed lookups", async () => {
  mocks.query
    .mockResolvedValueOnce({ _tag: "Success", value: { links: [] } })
    .mockResolvedValueOnce({ _tag: "Failure" });
  await expect(openMcpThreadViaLink(current, other, navigate)).rejects.toThrow(/unavailable/);
  await expect(openMcpThreadViaLink(current, other, navigate)).rejects.toThrow(/Could not check/);
  expect(mocks.linked).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});
