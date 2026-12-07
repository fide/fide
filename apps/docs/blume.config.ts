import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineConfig } from "blume";

const STAGED_ROOT = NodePath.resolve(import.meta.dirname, ".staged");

// The sidebar follows the "Documentation index" section of `.staged/README.md`.
function sidebarFromReadme() {
  const readmePath = NodePath.join(STAGED_ROOT, "README.md");
  if (!NodeFS.existsSync(readmePath)) {
    throw new Error(
      `Missing staged docs at ${readmePath}. Run \`pnpm --filter @t3tools/docs prepare-docs\` first.`,
    );
  }
  const readme = NodeFS.readFileSync(readmePath, "utf8");
  const groups: { label: string; items: string[] }[] = [];
  let inIndex = false;
  for (const rawLine of readme.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Documentation index$/i.test(line)) {
      inIndex = true;
      continue;
    }
    if (!inIndex) continue;
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      groups.push({ label: heading[1], items: [] });
      continue;
    }
    const slug = /^-\s+\[[^\]]+\]\(\.\/([^)#]+)\.md/.exec(line)?.[1];
    if (slug) groups.at(-1)?.items.push(`/${slug}`);
  }
  return ["/", ...groups];
}

export default defineConfig({
  title: "Fide Docs",
  description:
    "How to install, use, and run Fide — the shared workspace and control plane for coding agents.",
  logo: { image: "/logo.svg", text: "Fide", href: "https://fide.work" },
  theme: { mode: "system", toggle: true },
  content: { root: STAGED_ROOT },
  navigation: {
    sidebar: sidebarFromReadme(),
  },
  feedback: false,
  integrations: [
    {
      name: "fide-theme-favicons",
      hooks: {
        "astro:config:setup": ({ updateConfig }) => {
          updateConfig({
            vite: {
              plugins: [
                {
                  name: "fide-theme-favicons",
                  enforce: "pre",
                  load(id) {
                    if (!id.endsWith("/blume/src/components/layout/Favicon.astro")) return;
                    const source = NodeFS.readFileSync(id, "utf8");
                    // Blume emits an unconditional light icon before the two theme-specific links.
                    const defaultLink =
                      '{favicon && <link href={withBase(favicon.href)} rel="icon" type={favicon.type} />}';
                    if (!source.includes(defaultLink)) {
                      throw new Error(
                        "Blume's favicon markup changed. Recheck the theme-specific links.",
                      );
                    }
                    return source.replace(defaultLink, "");
                  },
                },
              ],
            },
          });
        },
      },
    },
  ],
  seo: { robots: false },
  // Served from fide.work/docs.
  deployment: { site: "https://fide.work", base: "/docs" },
});
