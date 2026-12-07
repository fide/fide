import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { toFideDocsText } from "./docsRewrite.mjs";
import { resolveUpstreamUserDocsDir, SKIPPED_UPSTREAM_DOCS, stageDocs } from "./stage-docs.mjs";

NodeTest.test(
  "rewrites T3 Code user-facing names, URLs, and CLI commands while preserving internal identifiers",
  () => {
    NodeAssert.equal(
      toFideDocsText("Run `t3 up` to link T3 Code with T3 Connect at https://app.t3.codes."),
      "Run `fide up` to link Fide with Fide Connect at https://fide.work.",
    );
    NodeAssert.equal(
      toFideDocsText("Run `t3 up`, t3 workflow list, and t3 theme set nightfall."),
      "Run `fide up`, fide workflow list, and fide theme set nightfall.",
    );
    NodeAssert.equal(
      toFideDocsText('"worktreeSparsePatternsPath": ".t3/sparse-checkout"'),
      '"worktreeSparsePatternsPath": ".fide/sparse-checkout"',
    );
    NodeAssert.equal(
      toFideDocsText(
        "Keep `t3.json`, `T3CODE_BOOTSTRAP_FD`, `~/.t3/runtime`, `T3_WORKTREE_ROOT`, and `@t3tools/shared` untouched.",
      ),
      "Keep `t3.json`, `T3CODE_BOOTSTRAP_FD`, `~/.t3/runtime`, `T3_WORKTREE_ROOT`, and `@t3tools/shared` untouched.",
    );
    NodeAssert.equal(
      toFideDocsText(
        "Set `T3CODE_HOST`, `T3CODE_CURSOR_PROBE_TIMEOUT_MS`, and `T3CODE_OTLP_*_URL`.",
      ),
      "Set `FIDE_HOST`, `FIDE_GROK_PROBE_TIMEOUT_MS`, and `FIDE_OTLP_*_URL`.",
    );
    NodeAssert.equal(
      toFideDocsText("Edit `~/.t3/userdata/settings.json` or `<t3-home>/tools/`."),
      "Edit `~/.fide/userdata/settings.json` or `<fide-home>/tools/`.",
    );
    NodeAssert.equal(
      toFideDocsText(
        "Check `com.t3tools.t3code.service.plist`, `t3code-<domain>-<user>`, `t3code.service`, and `T3CODE_PORT=3773`.",
      ),
      "Check `work.fide.code.service.plist`, `fide-<domain>-<user>`, `fide.service`, and `FIDE_PORT=3774`.",
    );
    NodeAssert.equal(
      toFideDocsText(
        "Use `t3_thread_launch`, `t3_worktree_handoff`, and [troubleshooting](./t3-connect-troubleshooting.md).",
      ),
      "Use `fide_thread_launch`, `fide_worktree_handoff`, and [troubleshooting](./fide-connect-troubleshooting.md).",
    );
    NodeAssert.equal(
      toFideDocsText('Schema: "https://t3.codes/schema/t3.json"'),
      'Schema: "https://t3.codes/schema/t3.json"',
    );
    NodeAssert.equal(
      toFideDocsText("Connect a machine running Fide or T3 Code."),
      "Connect a machine running Fide or T3 Code.",
    );
    NodeAssert.equal(
      toFideDocsText("Run **Use T3 Code in another app (MCP)** to connect."),
      "Run **Use Fide in another app (MCP, A2A, SDK)** to connect.",
    );
  },
);

NodeTest.test(
  "staged docs have zero unintended T3 brand leaks and cover every upstream user guide",
  () => {
    const upstreamDir = resolveUpstreamUserDocsDir();
    const { stagedDir } = stageDocs({ upstreamDir });

    // Every skipped upstream file must still exist upstream so stale exclusions fail loudly.
    const upstreamFiles = new Set(
      NodeFS.readdirSync(upstreamDir).filter((name) => name.endsWith(".md")),
    );
    for (const skipped of Object.keys(SKIPPED_UPSTREAM_DOCS)) {
      NodeAssert.ok(upstreamFiles.has(skipped), `Stale SKIPPED_UPSTREAM_DOCS entry: ${skipped}`);
    }

    // Every staged doc (other than README.md) must appear in README.md's Documentation index.
    const readme = NodeFS.readFileSync(NodePath.join(stagedDir, "README.md"), "utf8");
    const indexedSlugs = new Set(
      [...readme.matchAll(/^- \[[^\]]+\]\(\.\/([^)#]+)\.md/gm)].map((match) => `${match[1]}.md`),
    );
    const stagedFiles = NodeFS.readdirSync(stagedDir)
      .filter((name) => name.endsWith(".md"))
      .sort();
    NodeAssert.ok(stagedFiles.includes("project-configuration.md"));
    NodeAssert.ok(!stagedFiles.includes("t3-json.md"));
    NodeAssert.ok(stagedFiles.includes("fide-connect-troubleshooting.md"));
    NodeAssert.ok(!stagedFiles.includes("t3-connect-troubleshooting.md"));
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(stagedDir, "project-configuration.md"), "utf8"),
      /^# Project configuration and actions\r?\n\r?\n[^\r\n]+Fide reads the same `t3\.json` as T3 Code, so one checked-in file works in both\./,
    );
    for (const name of stagedFiles) {
      if (name === "README.md") continue;
      NodeAssert.ok(
        indexedSlugs.has(name),
        `Staged doc ${name} is missing from docs/fide/README.md Documentation index`,
      );
    }

    // Allowed lines that intentionally reference T3 Code, internal bundle IDs, schema URL, or workflow global.
    const forkCredit = /Fide is a proud fork of \[T3 Code\]\(https:\/\/github\.com\/pingdotgg\/t3code\)/;
    const ALLOWED_LEAKS = {
      "README.md": [forkCredit],
      "install.md": [/Existing `T3CODE_\*` environment variable names still work/],
      "faq.md": [/How does Fide relate to T3 Code\?/, forkCredit],
      "environments.md": [/Fide or T3 Code/],
      "plugins.md": [/Environments running T3 Code can’t install plugins\./],
      "tools.md": [/environments running stock T3 Code/],
      "workflows.md": [/= T3;/, /`T3`, `Effect`/],
      "project-configuration.md": [
        /Fide reads the same `t3\.json` as T3 Code, so one checked-in file works in both\./,
        /https:\/\/t3\.codes\/schema\/t3\.json/,
      ],
      "managed-policy.md": [/com\.t3tools\.t3code/],
    };

    const LEAK_PATTERN =
      /\bT3\b|\bT3CODE_[A-Z0-9_*]+|t3\.codes|pingdotgg|T3 Chat|t3-code-remote|com\.t3tools|(?<![\w./@-])t3 (?:auth|browser|connect|doctor|pair|policy|serve|service|theme|thread|trace|triage|uninstall|up|update|workflow)\b|"\.t3\/sparse-checkout"|~\/\.t3\/(?!runtime\b)|<t3-home>|\bt3code\.service\b|\bt3code-<domain>-<user>|\bt3_(?:thread|worktree)_[a-z_]+\b|t3-connect-troubleshooting/;
    const leaks = [];
    for (const name of stagedFiles) {
      const lines = NodeFS.readFileSync(NodePath.join(stagedDir, name), "utf8").split("\n");
      const allow = ALLOWED_LEAKS[name] ?? [];
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (!LEAK_PATTERN.test(line)) continue;
        if (allow.some((pattern) => pattern.test(line))) continue;
        leaks.push(`${name}:${index + 1}: ${line}`);
      }
    }
    NodeAssert.deepEqual(
      leaks,
      [],
      `Unexpected T3 brand leaks in staged docs:\n${leaks.join("\n")}`,
    );
  },
);
