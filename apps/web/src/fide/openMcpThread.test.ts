import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { useNavigate } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { openMcpThreadViaLink } from "./openMcpThread";

const current = { environmentId: EnvironmentId.make("one"), threadId: ThreadId.make("same") };
const other = { ...current, environmentId: EnvironmentId.make("two") };

function makeDeps(
  overrides: Partial<NonNullable<Parameters<typeof openMcpThreadViaLink>[3]>> = {},
) {
  const readEnvironment = vi.fn(() => null);
  const fetchLinkedEnvironmentNames = vi.fn(async () => ({
    _tag: "Success" as const,
    value: { links: [{ environmentId: other.environmentId, label: "Remote" }] },
  }));
  const openLinkedThreadRead = vi.fn();
  const navigate = vi.fn() as unknown as ReturnType<typeof useNavigate>;
  return {
    navigate,
    deps: {
      readEnvironment,
      offersLinkedEnvironments: () => true,
      fetchLinkedEnvironmentNames,
      openLinkedThreadRead,
      ...overrides,
    },
    spies: { readEnvironment, fetchLinkedEnvironmentNames, openLinkedThreadRead },
  };
}

it("uses direct navigation for current and connected destinations", async () => {
  const { navigate, deps, spies } = makeDeps();
  expect(await openMcpThreadViaLink(current, current, navigate, deps)).toBe(false);
  expect(
    await openMcpThreadViaLink(current, other, navigate, {
      ...deps,
      readEnvironment: () => ({ connection: { phase: "connected" } }),
    }),
  ).toBe(false);
  expect(spies.fetchLinkedEnvironmentNames).not.toHaveBeenCalled();
});

it("reads a linked thread through the source even with identical thread IDs", async () => {
  const { navigate, deps, spies } = makeDeps();
  expect(await openMcpThreadViaLink(current, other, navigate, deps)).toBe(true);
  expect(spies.openLinkedThreadRead).toHaveBeenCalledWith(
    expect.objectContaining({
      target: { ...other, viaEnvironmentId: current.environmentId, label: "Remote", title: null },
    }),
  );
});

it("refuses unknown destinations and failed lookups", async () => {
  const { navigate, deps, spies } = makeDeps({
    fetchLinkedEnvironmentNames: vi
      .fn()
      .mockResolvedValueOnce({ _tag: "Success", value: { links: [] } })
      .mockResolvedValueOnce({ _tag: "Failure" }),
  });
  await expect(openMcpThreadViaLink(current, other, navigate, deps)).rejects.toThrow(/unavailable/);
  await expect(openMcpThreadViaLink(current, other, navigate, deps)).rejects.toThrow(
    /Could not check/,
  );
  expect(spies.openLinkedThreadRead).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});
