import { assert, it } from "@effect/vitest";

import { toolForAppView } from "./pluginToolNames.ts";

it("sends a plugin view's tool calls to its plugin's prefixed tools on Fide's server only", () => {
  const view = { server: "fide", tool: "excalidraw__create_view" };
  assert.equal(toolForAppView(view, "save_checkpoint"), "excalidraw__save_checkpoint");
  assert.equal(toolForAppView({ server: "fide", tool: "html_preview" }, "x"), "x");
  assert.equal(toolForAppView({ server: "excalidraw", tool: "create_view" }, "x"), "x");
});
