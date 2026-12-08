import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { toFideDocsText } from "./docsRewrite.mjs";

const DOCS_APP_ROOT = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = NodePath.resolve(DOCS_APP_ROOT, "../..");
export const SKILLS_DIR = NodePath.join(REPO_ROOT, "skills");

/**
 * Upstream skill folders under `skills/` and the Fide skill folder generated from each.
 * Upstream skill files stay untouched so `t3code/main` merges stay conflict-free.
 */
export const UPSTREAM_SKILLS = {
  "t3-workflows": "fide-workflows",
};

export function renderFideSkill(upstreamMarkdown) {
  return toFideDocsText(upstreamMarkdown);
}

export function syncSkills({ skillsDir = SKILLS_DIR } = {}) {
  const synced = [];
  for (const [upstreamName, fideName] of Object.entries(UPSTREAM_SKILLS)) {
    const src = NodePath.join(skillsDir, upstreamName, "SKILL.md");
    const dstDir = NodePath.join(skillsDir, fideName);
    const dst = NodePath.join(dstDir, "SKILL.md");
    const rendered = renderFideSkill(NodeFS.readFileSync(src, "utf8"));
    NodeFS.mkdirSync(dstDir, { recursive: true });
    NodeFS.writeFileSync(dst, rendered);
    synced.push({ upstreamName, fideName, dst });
  }
  return synced;
}

if (
  process.argv[1] &&
  NodeURL.fileURLToPath(import.meta.url) === NodePath.resolve(process.argv[1])
) {
  const synced = syncSkills();
  for (const { upstreamName, fideName } of synced) {
    console.log(`Synced skills/${fideName}/SKILL.md from skills/${upstreamName}/SKILL.md.`);
  }
}
