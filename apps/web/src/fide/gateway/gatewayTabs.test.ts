import { expect, it } from "vite-plus/test";
import {
  skillHash,
  skillDetail,
  connectionDetail,
  connectionHash,
  toolsScopeHash,
} from "./gatewayTabs";

it.each(["skills", "apps", "accounts", ""])(
  "keeps the Tools tab '%s' when changing environment or project",
  (hash) => {
    expect(toolsScopeHash({ pathname: "/settings/tools", hash })).toBe(hash);
  },
);

it("clears search targets and hashes outside Tools on scope changes", () => {
  expect(toolsScopeHash({ pathname: "/settings/tools", hash: "mcp-servers" })).toBe("");
  expect(toolsScopeHash({ pathname: "/settings/general", hash: "skills" })).toBe("");
});

it("keeps workspace and connection identity across detail tabs and scope changes", () => {
  for (const id of [null, "full", "conn_123"]) {
    for (const tab of ["details", "projects", "connect", "authorizations"] as const) {
      const hash = connectionHash("team-1", id, tab);
      expect(connectionDetail(hash)).toEqual({ workspace: "team-1", id, tab });
      expect(toolsScopeHash({ pathname: "/settings/tools", hash })).toBe(hash);
    }
  }
  expect(connectionDetail(connectionHash("team", "a"))?.tab).toBe("details");
  expect(connectionDetail("servers/team/named//authorizations")).toBeNull();
  expect(connectionDetail("servers/team/full/invalid")).toBeNull();
});

it("keeps skill pages distinct from the list and safely handles encoded names", () => {
  const name = "provider/review #1 %";
  const hash = skillHash(name);
  expect(skillDetail(hash)).toBe(name);
  expect(toolsScopeHash({ pathname: "/settings/tools", hash })).toBe(hash);
  for (const invalid of ["skills", "skills/", "skills/%zz", "apps"])
    expect(skillDetail(invalid)).toBeNull();
});
