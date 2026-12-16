// oxlint-disable effecttsgo/node-builtin-import -- Vite build plugin run in Node, not app code.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { Plugin } from "vite-plus";

import { fideUiTextPlugin } from "@t3tools/shared/fide/uiTextBuild";
import { mobileAppLinks } from "../../mobile/appIdentity.ts";
import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";

// A developer's .env.local configures Fide Cloud, which changes what the cloud config reports.
export const fideTestEnv = { VITE_CONVEX_URL: "" };

/**
 * Fide's resolve and dev-server overrides, merged into the upstream web config, and the UI
 * text rewrite. Vitest runs upstream text unchanged so upstream tests pass as they are.
 */
export function fideVitePlugin(): Plugin[] {
  const uiText: Plugin[] = process.env.VITEST ? [] : [fideUiTextPlugin()];
  return [
    ...uiText,
    {
      name: "fide:mobile-app-links",
      apply: "build",
      async writeBundle({ dir }) {
        if (!dir) throw new Error("Fide web build must specify its output directory.");
        const directory = NodePath.join(dir, ".well-known");
        await NodeFSP.mkdir(directory, { recursive: true });
        await Promise.all(
          Object.entries(mobileAppLinks(loadRepoEnv())).map(([file, association]) =>
            NodeFSP.writeFile(NodePath.join(directory, file), `${JSON.stringify(association)}\n`),
          ),
        );
      },
    },
    {
      name: "fide",
      config() {
        // Read here, not at import: vite.config.ts loads the repo env into process.env after its imports.
        // The Fide backend's site URL, reached through the same-origin auth path in dev.
        const authProxyTarget = process.env.CONVEX_SITE_PROXY_TARGET?.trim() || "";
        return {
          resolve: {
            // Fide has no Clerk: the Connect UI's Clerk hooks read the Fide session instead, and
            // desktop's Clerk shell never loads clerk-js.
            alias: [
              {
                find: /^@clerk\/(react|electron\/react|electron\/passkeys)$/,
                replacement: `${import.meta.dirname}/../src/fide/clerkShim.tsx`,
              },
            ],
          },
          ...(authProxyTarget
            ? {
                server: {
                  proxy: {
                    "/fide/api/auth": {
                      target: authProxyTarget,
                      changeOrigin: true,
                      rewrite: (path: string) => path.replace(/^\/fide/, ""),
                    },
                  },
                },
              }
            : {}),
        };
      },
    },
  ];
}
