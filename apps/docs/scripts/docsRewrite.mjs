/**
 * Mirrors `packages/shared/src/fide/uiText.ts` for staging `docs/user/` into `apps/docs/.staged/`.
 * Internal identifiers (`t3.json`, `T3CODE_*`, `~/.t3`, `@t3tools/*`, `t3-thread://`) stay upstream's.
 */

const KEPT_PHRASES = [
  "Fide or T3 Code",
  "Start Fide or T3 Code there first",
  "https://t3.codes/schema/t3.json",
  "T3 Tools, Inc.",
];

const CLI_SUBCOMMANDS =
  "auth|browser|connect|doctor|pair|policy|serve|service|theme|thread|trace|triage|uninstall|up|update|workflow|--help|--version";

const DOCS_REWRITES = [
  // Product & feature names
  [/\bUse T3 Code in another app \(MCP\)/g, "Use Fide in another app (MCP, A2A, SDK)"],
  [/\bT3 Connect\b/g, "Fide Connect"],
  [/\bT3 Code\b/g, "Fide"],
  [/\bT3-delegated\b/g, "Fide-delegated"],
  [/\bT3-managed\b/g, "Fide-managed"],
  [/\bT3's\b/g, "Fide's"],
  [/\bT3’s\b/g, "Fide’s"],
  [
    /\bT3 (home|servers?|Servers?|process|system footprint|operations|desktop|environments?|project file|threads?|relay|tunnel|account|CLI|app|window|tabs?|sidebar|composer|clients?|settings|notifications?|workflows?|tools|terminal|data directory|triage playbook)\b/g,
    "Fide $1",
  ],
  [/\bT3 (requests zero data retention|could not ask for approval)\b/g, "Fide $1"],
  [/\bWhen true, T3 stops\b/g, "When true, Fide stops"],
  [/\bopen T3;/g, "open Fide;"],
  [/, T3 pauses\b/g, ", Fide pauses"],
  [/\bolder T3(?=\s)/g, "older Fide"],
  [/\bthe T3 team\b/g, "the Fide team"],
  [/\ba T3 tool\b/g, "a Fide tool"],

  // URLs (specific before general)
  [/https:\/\/app\.t3\.codes/g, "https://fide.work"],
  [/\bapp\.t3\.codes\b/g, "fide.work"],
  [/https:\/\/t3\.codes\/download/g, "https://fide.work"],
  [/https:\/\/t3\.codes/g, "https://fide.work"],
  [/\bt3\.codes\b/g, "fide.work"],
  [/https:\/\/github\.com\/pingdotgg\/t3code/g, "https://github.com/fide/fide"],

  // Example paths & URLs in docs snippets (not hardcoded runtime paths)
  [/"\.t3\/sparse-checkout"/g, '".fide/sparse-checkout"'],
  [/https:\/\/it\.example\.com\/t3\b/g, "https://it.example.com/fide"],
  [/https:\/\/updates\.example\.com\/t3code\//g, "https://updates.example.com/fide/"],
  [/\b(claude mcp (?:add --transport http|login)|codex mcp (?:add|login)) t3\b/g, "$1 fide"],

  // CLI commands (preserves `t3.json`, `T3CODE_*`, `~/.t3`, `t3-thread://`, `@t3tools/*`)
  [/#host-scripts-t3-thread\b/g, "#host-scripts-fide-thread"],
  [/\bnpx t3@([A-Za-z0-9._<>-]+)/g, "npx fide@$1"],
  [/\b(sudo )?npx t3(?= )/g, "$1npx fide"],
  [/`t3(?=[ `\\])/g, "`fide"],
  [new RegExp(`(?<![\\w./@-])t3(?= (?:${CLI_SUBCOMMANDS})\\b)`, "g"), "fide"],
  [/\b(restart|Stop|Could not install|Could not remove|Could not add|Another) t3\b/g, "$1 fide"],
  [/\bt3 (command|CLI|subcommands?)\b/g, "fide $1"],
  [/^(\s*)t3(\s*)$/gm, "$1fide$2"],
];

function applyRewrites(text) {
  return DOCS_REWRITES.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  );
}

/**
 * Rewrites upstream T3 Code user-doc Markdown into Fide wording while preserving explicit interop
 * phrases and internal T3 identifiers.
 */
export function toFideDocsText(text) {
  let result = "";
  let rest = text;
  for (;;) {
    let earliest = null;
    for (const phrase of KEPT_PHRASES) {
      const index = rest.indexOf(phrase);
      if (index >= 0 && (earliest === null || index < earliest.index)) {
        earliest = { index, phrase };
      }
    }
    if (earliest === null) return result + applyRewrites(rest);
    result += applyRewrites(rest.slice(0, earliest.index)) + earliest.phrase;
    rest = rest.slice(earliest.index + earliest.phrase.length);
  }
}
