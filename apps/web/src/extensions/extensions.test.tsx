import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { createContext, use, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hasInitializedFideClients, resetFideClientsForTest } from "~/fide/fideClients";
import { fideExtension } from "~/fide/fideExtension";
import { checkDesktopStorage } from "~/lib/desktopCompatibility";
import {
  ExtensionDeviceApprovalPage,
  ExtensionProviders,
  ExtensionSettingsAccount,
  ExtensionSidebarFooter,
  PassthroughErrorBoundary,
} from "./host";
import { registeredExtensions } from "./registry";
import { ToolsSettingsView } from "./ToolsHost";
import type { FrontendExtension } from "./types";
import {
  parseQualifiedMenuAction,
  qualifyMenuItems,
  resolveToolsScopeHash,
  validateExtensions,
} from "./validate";

const linearExtension: FrontendExtension = {
  id: "linear",
  contribute: {
    sidebarFooter: [
      {
        id: "status",
        value: () => <div data-testid="linear-footer">Linear footer</div>,
      },
    ],
    toolsTabs: [
      {
        id: "issues",
        label: "Linear",
        hashSegment: "linear",
        group: "extension",
        matchesHash: (hash) => hash === "linear" || hash.startsWith("linear/"),
        Component: ({ hash }) => <div data-testid="linear-tab">{`Linear content:${hash}`}</div>,
      },
    ],
  },
};

function StubMcpPanel({ showScope = true }: { readonly showScope?: boolean } = {}) {
  return (
    <div data-testid="stock-mcp-panel" data-show-scope={String(showScope)}>
      Stock MCP panel
    </div>
  );
}

function StubScopeHeader() {
  return <div data-testid="t3-scope-sentence">T3 scope</div>;
}

afterEach(() => {
  resetFideClientsForTest();
  vi.unstubAllGlobals();
});

describe("validateExtensions", () => {
  it("accepts empty, default Fide, and compatible two-extension registries", () => {
    expect(() => validateExtensions([])).not.toThrow();
    expect(() => validateExtensions(registeredExtensions)).not.toThrow();
    expect(() => validateExtensions([fideExtension, linearExtension])).not.toThrow();
  });

  it("rejects duplicate extension IDs", () => {
    expect(() => validateExtensions([linearExtension, linearExtension])).toThrow(
      /duplicate extension id "linear"/,
    );
  });

  it("rejects duplicate qualified contribution IDs", () => {
    const duplicateContribution: FrontendExtension = {
      id: "alpha",
      contribute: {
        sidebarFooter: [
          { id: "widget", value: () => null },
          { id: "widget", value: () => null },
        ],
      },
    };
    expect(() => validateExtensions([duplicateContribution])).toThrow(
      /sidebarFooter contribution "alpha\.widget"/,
    );
  });

  it("rejects competing exclusive replacements and names both owners", () => {
    const competingDialog: FrontendExtension = {
      id: "other",
      replace: {
        accountDialog: () => null,
      },
    };
    expect(() => validateExtensions([fideExtension, competingDialog])).toThrow(
      /replace\.accountDialog has multiple owners: "fide" and "other"/,
    );

    const competingAccount: FrontendExtension = {
      id: "other",
      replace: {
        settingsAccount: ({ Original }) => <Original />,
      },
    };
    expect(() => validateExtensions([fideExtension, competingAccount])).toThrow(
      /replace\.settingsAccount has multiple owners: "fide" and "other"/,
    );

    const competingApproval: FrontendExtension = {
      id: "other",
      replace: {
        deviceApprovalPage: () => null,
      },
    };
    expect(() => validateExtensions([fideExtension, competingApproval])).toThrow(
      /replace\.deviceApprovalPage has multiple owners: "fide" and "other"/,
    );
  });

  it("rejects ambiguous Tools hash segments across tabs and MCP replacements", () => {
    const tabCollision: FrontendExtension = {
      id: "other",
      contribute: {
        toolsTabs: [
          {
            id: "my-apps",
            label: "Other Apps",
            hashSegment: "apps",
            Component: () => null,
          },
        ],
      },
    };
    expect(() => validateExtensions([fideExtension, tabCollision])).toThrow(
      /hash segment "apps" is claimed by both "fide\.apps" and "other\.my-apps"/,
    );

    const mcpCollision: FrontendExtension = {
      id: "other",
      contribute: {
        toolsTabs: [
          {
            id: "servers",
            label: "Custom servers",
            hashSegment: "servers",
            Component: () => null,
          },
        ],
      },
    };
    expect(() => validateExtensions([fideExtension, mcpCollision])).toThrow(
      /hash segment "servers" is claimed by both "fide\.replace\.toolsMcpPanel" and "other\.servers"/,
    );
  });
});

describe("menu action namespacing", () => {
  it("namespaces top-level and nested children and parses owner-only actions", () => {
    const raw: ContextMenuItem[] = [
      {
        id: "group",
        label: "Workspaces",
        children: [{ id: "toggle:ws_1", label: "Team A", checked: true }],
      },
    ];
    const fideItems = qualifyMenuItems("fide", raw);
    const linearItems = qualifyMenuItems("linear", raw);

    expect(fideItems[0]?.id).toBe("ext:fide:group");
    expect(fideItems[0]?.children?.[0]?.id).toBe("ext:fide:toggle:ws_1");
    expect(linearItems[0]?.children?.[0]?.id).toBe("ext:linear:toggle:ws_1");

    expect(parseQualifiedMenuAction(fideItems[0]!.children![0]!.id)).toEqual({
      extensionId: "fide",
      localId: "toggle:ws_1",
    });
    expect(parseQualifiedMenuAction(linearItems[0]!.children![0]!.id)).toEqual({
      extensionId: "linear",
      localId: "toggle:ws_1",
    });
    expect(parseQualifiedMenuAction("project-settings")).toBeNull();
  });
});

describe("host composition and isolation", () => {
  it("does not initialize Fide clients at module import or when Fide is not registered", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("window", { desktopBridge: {} });
    vi.stubGlobal("indexedDB", {
      databases: async () => [{ name: "t3code:connection-runtime", version: 5 }],
    });

    const html = renderToStaticMarkup(
      <ExtensionProviders extensions={[]}>
        <div data-testid="t3-app">T3 core</div>
        <ExtensionSidebarFooter extensions={[]} />
        <ExtensionSettingsAccount
          extensions={[]}
          Original={() => <div data-testid="t3-account">Stock T3 account</div>}
        />
      </ExtensionProviders>,
    );

    expect(html).toContain("T3 core");
    expect(html).toContain("Stock T3 account");
    expect(hasInitializedFideClients()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(checkDesktopStorage()).resolves.toBeUndefined();
  });

  it("nests providers in registration order (first outermost)", () => {
    const TraceContext = createContext<readonly string[]>([]);
    const makeProvider =
      (name: string) =>
      ({ children }: { readonly children: ReactNode }) => {
        const parent = use(TraceContext);
        return <TraceContext value={[...parent, name]}>{children}</TraceContext>;
      };
    const extA: FrontendExtension = { id: "alpha", Provider: makeProvider("alpha") };
    const extB: FrontendExtension = { id: "beta", Provider: makeProvider("beta") };

    function Reader() {
      return <span>{use(TraceContext).join(">")}</span>;
    }

    const html = renderToStaticMarkup(
      <ExtensionProviders extensions={[extA, extB]}>
        <Reader />
      </ExtensionProviders>,
    );
    expect(html).toBe("<span>alpha&gt;beta</span>");
  });

  it("passes children through PassthroughErrorBoundary on provider crash", () => {
    const boundary = new PassthroughErrorBoundary({
      children: <div>Broken provider subtree</div>,
      fallbackChildren: <div>Healthy T3 router</div>,
    });
    expect(renderToStaticMarkup(<>{boundary.render()}</>)).toBe(
      "<div>Broken provider subtree</div>",
    );

    const nextState = PassthroughErrorBoundary.getDerivedStateFromError();
    expect(nextState).toEqual({ failed: true });
    boundary.state = nextState;
    expect(renderToStaticMarkup(<>{boundary.render()}</>)).toBe("<div>Healthy T3 router</div>");
  });

  it("renders unavailable device approval page when no extension handles it", () => {
    const disabledHtml = renderToStaticMarkup(<ExtensionDeviceApprovalPage extensions={[]} />);
    expect(disabledHtml).toContain("Device approval unavailable");

    const customExt: FrontendExtension = {
      id: "custom",
      replace: {
        deviceApprovalPage: () => <div>Custom approval UI</div>,
      },
    };
    const enabledHtml = renderToStaticMarkup(
      <ExtensionDeviceApprovalPage extensions={[customExt]} />,
    );
    expect(enabledHtml).toContain("Custom approval UI");
  });

  it("renders additive sidebar contributions in registration order", () => {
    const first: FrontendExtension = {
      id: "first",
      contribute: {
        sidebarFooter: [{ id: "one", value: () => <span>First</span> }],
      },
    };
    const html = renderToStaticMarkup(
      <ExtensionSidebarFooter extensions={[first, linearExtension]} />,
    );
    expect(html.indexOf("First")).toBeGreaterThan(-1);
    expect(html.indexOf("Linear footer")).toBeGreaterThan(html.indexOf("First"));
  });
});

describe("ToolsSettingsView and scope hash resolution", () => {
  it("renders stock ToolsSettingsPanel unchanged with no active extensions", () => {
    const html = renderToStaticMarkup(
      <ToolsSettingsView
        hash=""
        navigateTab={() => {}}
        extensions={[]}
        DefaultMcpPanel={StubMcpPanel}
        ScopeHeader={StubScopeHeader}
      />,
    );
    expect(html).toContain('data-testid="stock-mcp-panel"');
    expect(html).toContain('data-show-scope="true"');
    expect(html).not.toContain('data-testid="t3-scope-sentence"');
  });

  it("composes a second extension tab alongside stock MCP without duplicate scope headers", () => {
    const mcpHtml = renderToStaticMarkup(
      <ToolsSettingsView
        hash=""
        navigateTab={() => {}}
        extensions={[linearExtension]}
        DefaultMcpPanel={StubMcpPanel}
        ScopeHeader={StubScopeHeader}
      />,
    );
    expect(mcpHtml).toContain("MCP servers");
    expect(mcpHtml).toContain("Linear");
    expect(mcpHtml).toContain('data-testid="t3-scope-sentence"');
    expect(mcpHtml).toContain('data-testid="stock-mcp-panel"');
    expect(mcpHtml).toContain('data-show-scope="false"');

    const linearHtml = renderToStaticMarkup(
      <ToolsSettingsView
        hash="linear/team-1"
        navigateTab={() => {}}
        extensions={[linearExtension]}
        DefaultMcpPanel={StubMcpPanel}
        ScopeHeader={StubScopeHeader}
      />,
    );
    expect(linearHtml).toContain("Linear content:linear/team-1");
    expect(linearHtml).not.toContain('data-testid="stock-mcp-panel"');
  });

  it("preserves valid Tools fragments across extensions and clears search targets", () => {
    const combo = [fideExtension, linearExtension];
    expect(resolveToolsScopeHash({ pathname: "/settings/tools", hash: "skills" }, combo)).toBe(
      "skills",
    );
    expect(
      resolveToolsScopeHash({ pathname: "/settings/tools", hash: "skills/my-skill" }, combo),
    ).toBe("skills/my-skill");
    expect(resolveToolsScopeHash({ pathname: "/settings/tools", hash: "apps" }, combo)).toBe(
      "apps",
    );
    expect(resolveToolsScopeHash({ pathname: "/settings/tools", hash: "accounts" }, combo)).toBe(
      "accounts",
    );
    expect(
      resolveToolsScopeHash(
        { pathname: "/settings/tools", hash: "servers/team-1/full/details" },
        combo,
      ),
    ).toBe("servers/team-1/full/details");
    expect(
      resolveToolsScopeHash({ pathname: "/settings/tools", hash: "linear/issues" }, combo),
    ).toBe("linear/issues");
    expect(resolveToolsScopeHash({ pathname: "/settings/tools", hash: "mcp-servers" }, combo)).toBe(
      "",
    );
    expect(resolveToolsScopeHash({ pathname: "/settings/general", hash: "apps" }, combo)).toBe("");
    expect(resolveToolsScopeHash({ pathname: "/settings/tools", hash: "apps" }, [])).toBe("");
  });
});
