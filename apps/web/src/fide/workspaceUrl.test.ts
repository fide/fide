import {
  createHashHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import generated from "../routeTree.gen.ts?raw";
import {
  appRootSegments,
  classifyFirstSegment,
  createWorkspaceUrlRewrite,
  GLOBAL_ROUTE_SEGMENTS,
  getFideUrlWorkspaceSlug,
  prefixWorkspacePath,
  resolveActiveWorkspace,
  shouldRedirectRootToWorkspace,
  splitWorkspacePath,
  workspaceSwitchHref,
} from "./workspaceUrl";

const APP = new Set(["settings", "pair", "connect", "new"]);
const UUID = "0b9f1f0e-3c1d-4b6a-8f55-2f1e7a9c0d11";
const SANDBOX = "environment_abcdefghjkmnpqrs";

describe("classifyFirstSegment", () => {
  it("separates app routes, environment ids, and workspace slugs", () => {
    expect(classifyFirstSegment("settings", APP)).toBe("app");
    expect(classifyFirstSegment(UUID, APP)).toBe("environment");
    expect(classifyFirstSegment(SANDBOX, APP)).toBe("environment");
    expect(classifyFirstSegment("acme", APP)).toBe("workspace");
    expect(classifyFirstSegment("workspace_abcdefghjkmnpqrs", APP)).toBe("workspace");
  });
});

describe("splitWorkspacePath and prefixWorkspacePath", () => {
  it.each([
    [`/acme/${UUID}/t1`, "acme", `/${UUID}/t1`],
    [`/acme/${SANDBOX}/t1`, "acme", `/${SANDBOX}/t1`],
    ["/acme/settings/general", "acme", "/settings/general"],
    ["/acme", "acme", "/"],
  ])("round-trips %s", (external, slug, internal) => {
    expect(splitWorkspacePath(external, APP)).toEqual({ workspaceSlug: slug, pathname: internal });
    expect(prefixWorkspacePath(internal, slug)).toBe(external);
  });

  it.each([`/${UUID}/t1`, "/environment_abcdefghjkmnpqrs/t1", "/settings/general", "/", "/pair"])(
    "leaves %s unchanged with no workspace",
    (pathname) => {
      expect(splitWorkspacePath(pathname, APP)).toEqual({ workspaceSlug: null, pathname });
      expect(prefixWorkspacePath(pathname, null)).toBe(pathname);
    },
  );

  it.each([
    ["/%E0%A4%A/settings", "%E0%A4%A", "/settings"],
    ["/%ZZ/chat", "%ZZ", "/chat"],
  ])("keeps a malformed workspace segment in %s as its raw slug", (external, slug, internal) => {
    expect(splitWorkspacePath(external, APP)).toEqual({ workspaceSlug: slug, pathname: internal });
  });

  it("keeps global routes unprefixed", () => {
    for (const segment of GLOBAL_ROUTE_SEGMENTS) {
      expect(prefixWorkspacePath(`/${segment}`, "acme")).toBe(`/${segment}`);
    }
    expect(prefixWorkspacePath("/connect/device", "acme")).toBe("/connect/device");
  });
});

describe("appRootSegments", () => {
  it("walks pathless layouts and skips parameter segments", () => {
    const root = createRootRoute();
    const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
    const settings = createRoute({ getParentRoute: () => chat, path: "/settings" });
    const general = createRoute({ getParentRoute: () => settings, path: "/general" });
    const thread = createRoute({ getParentRoute: () => chat, path: "/$environmentId/$threadId" });
    const index = createRoute({ getParentRoute: () => chat, path: "/" });
    const pair = createRoute({ getParentRoute: () => root, path: "/pair" });
    const device = createRoute({ getParentRoute: () => root, path: "/connect/device" });
    const tree = root.addChildren([
      chat.addChildren([settings.addChildren([general]), thread, index]),
      pair,
      device,
    ]);
    expect(appRootSegments(tree)).toEqual(new Set(["settings", "pair", "connect"]));
  });
});

describe("router with the workspace rewrite", () => {
  const root = createRootRoute();
  const index = createRoute({ getParentRoute: () => root, path: "/" });
  const settings = createRoute({ getParentRoute: () => root, path: "/settings/general" });
  const pair = createRoute({ getParentRoute: () => root, path: "/pair" });
  const thread = createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" });
  const routeTree = root.addChildren([index, settings, pair, thread]);

  function makeRouter(initial: string) {
    return createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [initial] }),
      rewrite: createWorkspaceUrlRewrite(appRootSegments(routeTree)),
    });
  }

  beforeEach(() => {
    makeRouter("/");
  });

  it("matches upstream routes under a workspace and records its slug", async () => {
    const router = makeRouter(`/acme/${UUID}/t1`);
    await router.load();
    expect(getFideUrlWorkspaceSlug()).toBe("acme");
    expect(router.state.location.pathname).toBe(`/${UUID}/t1`);
    expect(router.state.matches.at(-1)?.routeId).toBe(thread.id);
    expect(router.state.matches.at(-1)?.params).toEqual({ environmentId: UUID, threadId: "t1" });
  });

  it("switches workspace by navigation and prefixes links with the current one", async () => {
    const router = makeRouter(`/acme/${UUID}/t1`);
    await router.load();
    const loads = router.state.matches.at(-1)?.id;

    expect(router.buildLocation({ to: "/settings/general" }).publicHref).toBe(
      "/acme/settings/general",
    );
    expect(router.buildLocation({ to: "/pair", search: { code: "x" } }).publicHref).toBe(
      "/pair?code=x",
    );

    router.history.push(`/beta/${UUID}/t1`);
    await router.load();
    expect(getFideUrlWorkspaceSlug()).toBe("beta");
    expect(router.history.location.pathname).toBe(`/beta/${UUID}/t1`);
    // Same route and params: the thread match survives the switch instead of reloading.
    expect(router.state.matches.at(-1)?.id).toBe(loads);

    await router.navigate({ to: "/settings/general" });
    expect(router.history.location.pathname).toBe("/beta/settings/general");
  });

  it("serves unprefixed URLs with no workspace", async () => {
    const router = makeRouter(`/${UUID}/t1`);
    await router.load();
    expect(getFideUrlWorkspaceSlug()).toBeNull();
    expect(router.buildLocation({ to: "/settings/general" }).publicHref).toBe("/settings/general");
    await router.navigate({ to: "/pair" });
    expect(router.history.location.pathname).toBe("/pair");
  });

  it("keeps desktop hash history routes unprefixed", async () => {
    const hashWindow = {
      location: {
        href: "file:///app/index.html#/settings/general",
        pathname: "/app/index.html",
        search: "",
        hash: "#/settings/general",
      },
      history: {
        length: 1,
        state: null,
        pushState: () => {},
        replaceState: () => {},
        go: () => {},
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const router = createRouter({
      routeTree,
      history: createHashHistory({ window: hashWindow as never }),
      rewrite: createWorkspaceUrlRewrite(appRootSegments(routeTree)),
    });
    await router.load();
    expect(getFideUrlWorkspaceSlug()).toBeNull();
    expect(router.state.location.pathname).toBe("/settings/general");
    expect(router.buildLocation({ to: "/settings/general" }).publicHref).toBe("/settings/general");
  });
});

describe("shouldRedirectRootToWorkspace", () => {
  it("redirects plain root visits and leaves invites and other routes alone", () => {
    expect(shouldRedirectRootToWorkspace("/", "")).toBe(true);
    expect(shouldRedirectRootToWorkspace("/", "?utm=1")).toBe(true);
    expect(shouldRedirectRootToWorkspace("/", "?fideInvite=abc")).toBe(false);
    expect(shouldRedirectRootToWorkspace("/settings/general", "")).toBe(false);
    expect(shouldRedirectRootToWorkspace("/acme", "")).toBe(false);
    expect(shouldRedirectRootToWorkspace("/login", "")).toBe(false);
  });
});

describe("resolveActiveWorkspace and workspaceSwitchHref", () => {
  const acme = { publicId: "workspace_acme", slug: "acme" };
  const beta = { publicId: "workspace_beta", slug: "beta" };

  it("prefers the URL slug over localStorage and never substitutes on an unknown URL slug", () => {
    expect(resolveActiveWorkspace([acme, beta], "acme", beta.publicId)).toBe(acme);
    expect(resolveActiveWorkspace([acme, beta], beta.publicId, acme.publicId)).toBe(beta);
    expect(resolveActiveWorkspace([acme, beta], "unknown", acme.publicId)).toBeNull();
  });

  it("uses localStorage then the first workspace on unprefixed URLs", () => {
    expect(resolveActiveWorkspace([acme, beta], null, beta.publicId)).toBe(beta);
    expect(resolveActiveWorkspace([acme, beta], null, "workspace_removed")).toBe(acme);
    expect(resolveActiveWorkspace([acme, beta], null, null)).toBe(acme);
    expect(resolveActiveWorkspace([], null, acme.publicId)).toBeNull();
  });

  it("keeps settings paths when switching workspace and resets other paths to workspace root", () => {
    expect(workspaceSwitchHref("/settings/hosting", "beta")).toBe("/beta/settings/hosting");
    expect(workspaceSwitchHref("/settings/members", "beta")).toBe("/beta/settings/members");
    expect(workspaceSwitchHref(`/${UUID}/t1`, "beta")).toBe("/beta");
    expect(workspaceSwitchHref("/", "beta")).toBe("/beta");
  });
});

describe("the fork's route tree", () => {
  it("still has a root route for every global segment", () => {
    // Importing the generated tree would load every route component, so read its declarations.
    for (const segment of GLOBAL_ROUTE_SEGMENTS) expect(generated).toContain(`path: '/${segment}'`);
  });
});
