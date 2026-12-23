import * as Cause from "effect/Cause";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  assignmentStatus,
  removalGrantIds,
  removeProjectAccess,
  filterProjectRows,
  inspectAssignment,
  matchConnectionServer,
  assignmentPatch,
  assignedProjects,
  setVisibleProjects,
  saveAssignments,
  finishProjectSignIn,
  isSignInInterrupted,
  connectionServerName,
  readAssignment,
  sameAssignment,
} from "./manageProjects.logic";

const isServerName = Schema.is(McpServerName);
const a = ProjectId.make("a");
const b = ProjectId.make("b");
const url = "https://gateway.test/mcp";
const name = connectionServerName("workspace", "connection");
const server = { enabled: true, transport: { type: "http" as const, url, headers: [] } };
const empty = { mcpServers: {}, projectSettingsOverrides: {} };
const both = {
  mcpServers: {},
  projectSettingsOverrides: {
    [a]: { defaultProjectScripts: [], mcpServers: { [name]: server, other: server } },
    [b]: { mcpServers: { [name]: server } },
  },
};
const all = { mcpServers: { [name]: server }, projectSettingsOverrides: {} };

describe("Manage projects", () => {
  it("keeps selected checkouts visible exactly once across search and environment filters", () => {
    const local = { environmentId: "local", selected: true, matches: true };
    const remote = { ...local, environmentId: "remote" };
    const hidden = { ...local, matches: false };
    const both = { ...remote, matches: false };
    const rows = [
      local,
      remote,
      hidden,
      both,
      { ...hidden, selected: false },
      { ...remote, selected: false },
    ];
    expect(filterProjectRows(rows, "local")).toEqual({
      visible: [local],
      outsideSearch: [hidden],
      otherEnvironments: [remote, both],
    });
    expect(filterProjectRows(rows)).toEqual({
      visible: [local, remote, rows[5]],
      outsideSearch: [hidden, both],
      otherEnvironments: [],
    });
  });

  it("keeps other checkouts selected when narrowing an environment-wide grant during search", () => {
    const ids = [a, b];
    const selection = setVisibleProjects("all", [a], new Set(ids), false);
    const sections = filterProjectRows(
      ids.map((id) => ({
        id,
        environmentId: "local",
        selected: selection.includes(id),
        matches: id === a,
      })),
    );
    expect(sections.visible.map((row) => row.id)).toEqual([a]);
    expect(sections.outsideSearch.map((row) => row.id)).toEqual([b]);
  });

  it("selects visible projects without granting future access or clearing hidden projects", () => {
    const c = ProjectId.make("c");
    const projects = new Set([a, b, c]);
    expect(setVisibleProjects([a, c], [a, b], projects, true)).toEqual([a, c, b]);
    expect(setVisibleProjects([a, b, c], [a, b], projects, false)).toEqual([c]);
    expect(setVisibleProjects("all", [a, b], projects, false)).toEqual([c]);
    expect(setVisibleProjects("all", [a, b], projects, true)).toBe("all");
    expect(setVisibleProjects([], [a, b, c], projects, true)).toEqual([a, b, c]);
  });

  it("links only matching Fide configurations in the selected workspace", () => {
    const connections = [{ id: "connection", name: "Design" }];
    const match = (key: string, config = server) =>
      matchConnectionServer("workspace", "https://gateway.test", connections, key, config);
    expect(match(name)).toEqual(connections[0]);
    expect(match(name, { ...server, enabled: false })).toEqual(connections[0]);
    expect(match(connectionServerName("workspace", null))).toEqual({
      id: null,
      name: "Full access",
    });
    expect(match(connectionServerName("other", "connection"))).toBeUndefined();
    expect(match("manual")).toBeUndefined();
    expect(
      match(name, { ...server, transport: { ...server.transport, url: url + "/other" } }),
    ).toBeUndefined();
    expect(
      matchConnectionServer("workspace", "https://gateway.test", [], name, server),
    ).toBeUndefined();
  });

  it("reports the environment sign-in separately from project selection", () => {
    const signedIn = { name, summary: url, signIn: "signed-in" as const };
    expect(assignmentStatus(false, true, undefined, false)).toBe("Not assigned");
    expect(assignmentStatus(true, true, undefined, true)).toBe("Checking…");
    expect(assignmentStatus(true, true, undefined, false)).toBe("Status unavailable");
    expect(assignmentStatus(true, false, signedIn, false)).toBe("Gateway off");
    expect(assignmentStatus(true, true, signedIn, false)).toBe("Signed in");
    expect(assignmentStatus(true, true, { ...signedIn, signIn: "signed-out" }, false)).toBe(
      "Signed out",
    );
    expect(assignmentStatus(true, true, { ...signedIn, signIn: "unreachable" }, false)).toBe(
      "Unavailable",
    );
  });

  it("keeps Full access separate from named connections and other workspaces", () => {
    const full = connectionServerName("workspace", null);
    expect(isServerName(full)).toBe(true);
    expect(full).not.toBe(connectionServerName("workspace", "full"));
    expect(full).not.toBe(connectionServerName("other", null));
    expect(readAssignment(both, full, url)).toEqual([]);
    expect(assignmentPatch(both, full, url, [], [b])).toEqual({
      projectSettingsOverrides: { [b]: { mcpServers: { [name]: server, [full]: server } } },
    });
  });
  it("identifies each workspace connection independently of its display name", () => {
    expect(isServerName(name)).toBe(true);
    expect(connectionServerName("other", "connection")).not.toBe(name);
    expect(connectionServerName("workspace", "other")).not.toBe(name);
    expect(readAssignment(both, name, url)).toEqual([a, b]);
    expect(readAssignment(all, name, url)).toBe("all");
    expect(readAssignment(both, "unrelated", url)).toEqual([]);
  });
  it("leaves conflicting and customized entries to the MCP editor", () => {
    expect(readAssignment(both, name, url + "/other")).toBeNull();
    expect(readAssignment({ ...both, mcpServers: all.mcpServers }, name, url)).toBeNull();
    const disabled = { ...empty, mcpServers: { [name]: { ...server, enabled: false } } };
    expect(readAssignment(disabled, name, url)).toBeNull();
    expect(inspectAssignment(disabled, name, url)).toBe("disabled");
    expect(inspectAssignment(disabled, name, url + "/other")).toBeNull();
    expect(
      readAssignment(
        {
          ...empty,
          projectSettingsOverrides: { [a]: { mcpServers: { [name]: { enabled: false } } } },
        },
        name,
        url,
      ),
    ).toBeNull();
  });
  it("keeps an empty selection distinct from all projects", () => {
    expect(assignmentPatch(empty, name, url, [], [])).toEqual({});
    expect(sameAssignment("all", [])).toBe(false);
    expect(sameAssignment([a, b], [b, a])).toBe(true);
    expect(assignmentPatch(empty, name, url, [], "all")).toEqual({ mcpServers: all.mcpServers });
  });
  it("can narrow all projects to two explicit projects", () => {
    expect(assignmentPatch(all, name, url, "all", [a, b])).toEqual({
      mcpServers: { [name]: null },
      projectSettingsOverrides: {
        [a]: { mcpServers: { [name]: server } },
        [b]: { mcpServers: { [name]: server } },
      },
    });
  });
  it("removes one project without touching another project or unrelated settings", () => {
    expect(assignmentPatch(both, name, url, [a, b], [b])).toEqual({
      projectSettingsOverrides: {
        [a]: { defaultProjectScripts: [], mcpServers: { other: server } },
      },
    });
  });
  it("cleans up empty overrides when switching to all projects or removing access", () => {
    const changes = {
      [a]: { defaultProjectScripts: [], mcpServers: { other: server } },
      [b]: null,
    };
    expect(assignmentPatch(both, name, url, [a, b], "all")).toEqual({
      mcpServers: all.mcpServers,
      projectSettingsOverrides: changes,
    });
    expect(assignmentPatch(both, name, url, [a, b], [])).toEqual({
      projectSettingsOverrides: changes,
    });
    expect(assignmentPatch(all, name, url, "all", [])).toEqual({ mcpServers: { [name]: null } });
  });
});

describe("multi-environment project assignments", () => {
  it("lists a project once across environments and puts the selected scope first", () => {
    const member = (environmentId: string, id: typeof a) => ({ environmentId, id });
    const groups = [
      { projectKey: "api", displayName: "api", memberProjects: [member("mac", a)] },
      {
        projectKey: "web",
        displayName: "web",
        memberProjects: [member("mac", b), member("vm", a)],
      },
    ];
    const mac = { environmentId: "mac", label: "Mac", selection: [a, b] };
    const vm = { environmentId: "vm", label: "VM", selection: [a] };
    const list = (assignments: Parameters<typeof assignedProjects>[0], current = "") =>
      assignedProjects(assignments, groups, (environmentId) => environmentId === current).map(
        (entry) => [entry.name, entry.environments],
      );
    expect(list([])).toEqual([]);
    expect(list([mac, vm])).toEqual([
      ["api", ["Mac"]],
      ["web", ["Mac", "VM"]],
    ]);
    expect(list([mac, vm], "vm")[0]).toEqual(["web", ["Mac", "VM"]]);
    expect(list([mac, { ...vm, selection: "all" }])[0]).toEqual(["All projects", ["VM"]]);
    expect(list([{ ...vm, selection: [b] }])).toEqual([["Unknown project", ["VM"]]]);
  });
  it("keeps other checkouts when narrowing All projects from a filtered list", () => {
    expect(setVisibleProjects("all", [a], new Set([a, b]), false)).toEqual([b]);
    expect(setVisibleProjects([a], [b], new Set([a, b]), true)).toEqual([a, b]);
    expect(setVisibleProjects([a, b], [b], new Set([a, b]), false)).toEqual([a]);
  });
  it("retains only failed environments for retry even when another finishes later", async () => {
    const calls: string[] = [];
    const failed = await saveAssignments(["local", "remote", "offline"], async (id) => {
      calls.push(id);
      if (id === "remote") throw new Error("Approval denied");
      if (id === "offline") throw new Error("Offline");
      await Promise.resolve();
    });
    expect([...failed]).toEqual([
      ["remote", "Approval denied"],
      ["offline", "Offline"],
    ]);
    const retry = await saveAssignments([...failed.keys()], async (id) => {
      calls.push(id);
    });
    expect(retry.size).toBe(0);
    expect(calls).toEqual(["local", "remote", "offline", "remote", "offline"]);
  });
});

describe("project sign-in recovery", () => {
  it("distinguishes an interrupted T3 request from a denial", () => {
    expect(isSignInInterrupted(Cause.interrupt(123))).toBe(true);
    expect(isSignInInterrupted(Cause.fail(new Error("Access denied")))).toBe(false);
  });
  function scenario() {
    const controller = new AbortController();
    const calls: string[] = [];
    const options = {
      signal: controller.signal,
      previouslySaved: false,
      authorize: async (): Promise<"interrupted" | "complete"> => {
        calls.push("start");
        return "interrupted";
      },
      onRecovery: () => calls.push("recover"),
      check: async (): Promise<"signed-out" | "signed-in"> => {
        calls.push("check");
        return "signed-in";
      },
    };
    return { calls, options, controller };
  }
  it("accepts an interrupted completion when T3 stored the credential", async () => {
    const { calls, options } = scenario();
    await finishProjectSignIn(options);
    expect(calls).toEqual(["start", "recover", "check"]);
  });
  it("starts a fresh authorization once when the credential is missing", async () => {
    const { calls, options } = scenario();
    await finishProjectSignIn({
      ...options,
      check: async () => {
        calls.push("check");
        return "signed-out";
      },
      authorize: async () => {
        calls.push("start");
        return calls.length === 1 ? "interrupted" : "complete";
      },
    });
    expect(calls).toEqual(["start", "recover", "check", "start"]);
  });
  it("stops after one retry and a final check", async () => {
    const { calls, options } = scenario();
    await expect(
      finishProjectSignIn({ ...options, check: async () => "signed-out" }),
    ).rejects.toThrow("lost its connection");
    expect(calls).toEqual(["start", "recover", "start", "recover"]);
  });
  it("checks first on manual retry", async () => {
    const { calls, options } = scenario();
    await finishProjectSignIn({ ...options, previouslySaved: true });
    expect(calls).toEqual(["check"]);
  });
  it("does not retry a denied approval or uncertain status", async () => {
    const { calls, options } = scenario();
    await expect(
      finishProjectSignIn({
        ...options,
        authorize: async () => {
          throw new Error("Denied");
        },
      }),
    ).rejects.toThrow("Denied");
    expect(calls).toEqual([]);
    await expect(
      finishProjectSignIn({
        ...options,
        check: async () => {
          throw new Error("Unknown");
        },
      }),
    ).rejects.toThrow("Unknown");
    expect(calls).toEqual(["start", "recover"]);
  });
  it("stops recovery if the connection editor closed", async () => {
    const { calls, options, controller } = scenario();
    await expect(
      finishProjectSignIn({
        ...options,
        check: async () => {
          controller.abort();
          return "signed-out";
        },
      }),
    ).rejects.toThrow();
    expect(calls).toEqual(["start", "recover"]);
  });
});

describe("last project removal", () => {
  const grant = {
    name: "T3 Code",
    icon: null,
    lastActiveAt: null,
    connectedAt: "2026-12-20T00:00:00Z",
    environment: { id: "local", label: "Laptop" },
    access: { kind: "connection", connection: "conn", name: "Full access" } as const,
  };
  it("freezes only linked grants in the selected environment and connection", () => {
    const { environment: _environment, ...native } = grant;
    const clients = [
      { ...grant, id: "first" },
      { ...grant, id: "second" },
      { ...native, id: "native" },
      { ...grant, id: "other", environment: { id: "remote", label: "Laptop" } },
      { ...grant, id: "different", access: { ...grant.access, connection: "other" } },
      { ...grant, id: "full", access: { kind: "all" } as const },
    ];
    const frozen = removalGrantIds(clients, "local", "conn");
    clients.push({ ...grant, id: "reconnected" });
    expect(frozen).toEqual(["first", "second"]);
    expect(removalGrantIds(clients, "local", null)).toEqual(["full"]);
  });

  function removal() {
    const calls: string[] = [];
    const options = {
      name,
      url,
      before: [a, b],
      current: () => both,
      saved: false,
      grantIds: ["first"],
      signOut: async () => {
        calls.push("sign out");
      },
      save: async () => {
        calls.push("save");
        return empty;
      },
      onSaved: () => {
        calls.push("saved");
      },
      revoke: async (ids: readonly string[]) => {
        calls.push(...ids);
      },
    };
    return { calls, options };
  }
  it("only retries revocation after settings have been saved", async () => {
    const { calls, options } = removal();
    await expect(
      removeProjectAccess({
        ...options,
        revoke: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrow("offline");
    await removeProjectAccess({ ...options, current: () => empty, before: [], saved: true });
    expect(calls).toEqual(["sign out", "save", "saved", "first"]);
  });
  it("leaves unmapped sign-ins for manual revocation", async () => {
    const { calls, options } = removal();
    await removeProjectAccess({ ...options, grantIds: [] });
    expect(calls).toEqual(["sign out", "save"]);
  });
  it("stops if sign-out fails, the write fails, or access remains", async () => {
    const { calls, options } = removal();
    const fail = async () => {
      throw new Error("offline");
    };
    await expect(removeProjectAccess({ ...options, signOut: fail })).rejects.toThrow("offline");
    await expect(removeProjectAccess({ ...options, save: fail })).rejects.toThrow("offline");
    await expect(removeProjectAccess({ ...options, save: async () => both })).rejects.toThrow(
      "access changed",
    );
    expect(calls).toEqual(["sign out", "sign out"]);
  });
  it("stops when another client edits assignments during sign-out or before retry", async () => {
    const { calls, options } = removal();
    await expect(
      removeProjectAccess({ ...options, current: () => (calls.length ? all : both) }),
    ).rejects.toThrow("Assignments changed");
    await expect(removeProjectAccess({ ...options, saved: true, before: [] })).rejects.toThrow(
      "Assignments changed",
    );
    expect(calls).toEqual(["sign out"]);
  });
});
