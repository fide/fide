import { expect, it } from "vite-plus/test";
import { toolsScopeHash } from "./gatewayTabs";

it.each(["skills", "apps", "accounts", "connections", ""])(
  "keeps the Tools tab '%s' when changing environment or project",
  (hash) => {
    expect(toolsScopeHash({ pathname: "/settings/tools", hash })).toBe(hash);
  },
);

it("clears search targets and hashes outside Tools on scope changes", () => {
  expect(toolsScopeHash({ pathname: "/settings/tools", hash: "mcp-servers" })).toBe("");
  expect(toolsScopeHash({ pathname: "/settings/general", hash: "skills" })).toBe("");
});
