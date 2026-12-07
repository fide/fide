import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { toFideDocsText } from "./docsRewrite.mjs";

const DOCS_APP_ROOT = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = NodePath.resolve(DOCS_APP_ROOT, "../..");
const UPSTREAM_USER_DOCS_DIR = NodePath.join(REPO_ROOT, "docs/user");
const FIDE_USER_DOCS_DIR = NodePath.join(REPO_ROOT, "docs/fide");
const STAGED_DIR = NodePath.join(DOCS_APP_ROOT, ".staged");

/**
 * Upstream `docs/user/*.md` files omitted from Fide's published docs.
 * Tested by `docsRewrite.test.mjs` so upstream bumps fail loudly if a skipped file disappears.
 */
export const SKIPPED_UPSTREAM_DOCS = {
  "cursor.md": "Legacy T3 Code redirect stub pointing to providers-grok.md",
  "t3-connect-troubleshooting.md":
    "Replaced by Fide overlay docs/fide/fide-connect-troubleshooting.md",
  "thread-migration.md": "T3 Code V1-to-V2 SQLite migration guide; Fide started on V2",
};

export function resolveUpstreamUserDocsDir() {
  if (!NodeFS.existsSync(NodePath.join(UPSTREAM_USER_DOCS_DIR, "README.md"))) {
    throw new Error(`Expected upstream user docs at ${UPSTREAM_USER_DOCS_DIR}.`);
  }
  return UPSTREAM_USER_DOCS_DIR;
}

export function stageDocs({
  upstreamDir = resolveUpstreamUserDocsDir(),
  fideDocsDir = FIDE_USER_DOCS_DIR,
  stagedDir = STAGED_DIR,
} = {}) {
  NodeFS.rmSync(stagedDir, { recursive: true, force: true });
  NodeFS.mkdirSync(stagedDir, { recursive: true });

  const upstreamImages = NodePath.join(upstreamDir, "images");
  if (NodeFS.existsSync(upstreamImages)) {
    const stagedImages = NodePath.join(stagedDir, "images");
    NodeFS.mkdirSync(stagedImages, { recursive: true });
    for (const img of NodeFS.readdirSync(upstreamImages).sort()) {
      const src = NodePath.join(upstreamImages, img);
      const dst = NodePath.join(stagedImages, img);
      if (img.endsWith(".svg")) {
        NodeFS.writeFileSync(dst, toFideDocsText(NodeFS.readFileSync(src, "utf8")));
      } else {
        NodeFS.cpSync(src, dst, { recursive: true });
      }
    }
  }

  let inherited = 0;
  let skipped = 0;
  for (const name of NodeFS.readdirSync(upstreamDir).sort()) {
    if (!name.endsWith(".md")) continue;
    if (Object.hasOwn(SKIPPED_UPSTREAM_DOCS, name)) {
      skipped += 1;
      continue;
    }
    const raw = NodeFS.readFileSync(NodePath.join(upstreamDir, name), "utf8");
    const content = toFideDocsText(raw);
    if (name === "t3-json.md") {
      const intro = /^# Project configuration \(`t3\.json`\) and actions\r?\n\r?\n([^\r\n]+)/;
      if (!intro.test(content)) {
        throw new Error(
          `Update the project configuration intro rewrite for ${NodePath.join(upstreamDir, name)}.`,
        );
      }
      const guide = content.replace(
        intro,
        "# Project configuration and actions\n\n$1 Fide reads the same `t3.json` as T3 Code, so one checked-in file works in both.",
      );
      NodeFS.writeFileSync(NodePath.join(stagedDir, "project-configuration.md"), guide);
    } else {
      NodeFS.writeFileSync(NodePath.join(stagedDir, name), content);
    }
    inherited += 1;
  }

  let fideOwned = 0;
  let overridden = 0;
  if (NodeFS.existsSync(fideDocsDir)) {
    for (const name of NodeFS.readdirSync(fideDocsDir).sort()) {
      if (name === "images") {
        NodeFS.cpSync(NodePath.join(fideDocsDir, "images"), NodePath.join(stagedDir, "images"), {
          recursive: true,
        });
        continue;
      }
      if (!name.endsWith(".md")) continue;
      const dst = NodePath.join(stagedDir, name);
      if (NodeFS.existsSync(dst)) {
        overridden += 1;
      } else {
        fideOwned += 1;
      }
      NodeFS.cpSync(NodePath.join(fideDocsDir, name), dst);
    }
  }

  return { inherited, skipped, fideOwned, overridden, stagedDir };
}

if (
  process.argv[1] &&
  NodeURL.fileURLToPath(import.meta.url) === NodePath.resolve(process.argv[1])
) {
  const result = stageDocs();
  console.log(
    `Staged docs into ${result.stagedDir}: ${result.inherited} inherited, ${result.fideOwned} fide-owned, ${result.overridden} overridden, ${result.skipped} skipped.`,
  );
}
