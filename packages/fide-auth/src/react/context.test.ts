import { expect, it, vi } from "vite-plus/test";

import { reportWorkspaceChange } from "./context";

const workspace = { publicId: "ws_1", slug: "renamed" };

it("reports the workspace the mutation returned", async () => {
  const onChange = vi.fn();
  await reportWorkspaceChange(async () => workspace, onChange);
  expect(onChange).toHaveBeenCalledWith(workspace);
});

it("does not report a failed mutation", async () => {
  const onChange = vi.fn();
  await expect(
    reportWorkspaceChange(async () => {
      throw new Error("taken");
    }, onChange),
  ).rejects.toThrow("taken");
  expect(onChange).not.toHaveBeenCalled();
});

it("works without a host callback", async () => {
  const mutate = vi.fn(async () => workspace);
  await reportWorkspaceChange(mutate, undefined);
  expect(mutate).toHaveBeenCalledOnce();
});
