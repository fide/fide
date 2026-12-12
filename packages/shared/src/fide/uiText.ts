/**
 * Upstream sentences that name T3 Code on purpose and stay as they are, whatever else the
 * literal holds. Not a blanket "Fide" guard: only these exact phrases are kept.
 */
const KEPT_PHRASES: ReadonlyArray<string> = [
  // HostedEmptyState: the hosted app works with either server.
  "Start Fide or T3 Code there first",
  // DesktopCliShim.MARKER: written into launchers on disk, so it must match ones already there.
  "Written by T3 Code: runs the desktop app's bundled t3 CLI.",
];

// `t3` subcommands that `fide` runs unchanged, so a command shown with `t3` works as `fide`.
const CLI_SUBCOMMANDS = "auth|browser|connect|pair|serve|service|triage|update";
// Raw source literals represent newlines/tabs as `\n` / `\t`, whose letter defeats `\b`.
const BOUNDARY_BEFORE = "(?:(?<![A-Za-z0-9_])|(?<=(?<!\\\\)\\\\[nt]))";

/**
 * Exact upstream tokens and the Fide text users see instead, applied in order. Only these change:
 * T3 Chat (a separate product), `t3.json`, `T3CODE_*` variables, `~/.t3` paths, URLs,
 * `@t3tools/*` names and `t3-thread://` links stay as upstream has them.
 */
const UI_TEXT_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp(`${BOUNDARY_BEFORE}T3 Connect\\b`, "g"), "Fide Connect"],
  [new RegExp(`${BOUNDARY_BEFORE}T3 Code\\b`, "g"), "Fide"],
  [
    new RegExp(
      `${BOUNDARY_BEFORE}T3 (home|server|Server|process|system footprint|operations|desktop|environments?|project file|threads?)\\b`,
      "g",
    ),
    "Fide $1",
  ],
  [
    new RegExp(
      `${BOUNDARY_BEFORE}T3 (requests zero data retention|could not ask for approval)\\b`,
      "g",
    ),
    "Fide $1",
  ],
  [/\bWhen true, T3 stops\b/g, "When true, Fide stops"],
  [/\bT3 Tools’/g, "Fide’s"],
  [/\bT3 Tools'/g, "Fide's"],
  [/\bthe T3 team\b/g, "the Fide team"],
  [/\ba T3 tool\b/g, "a Fide tool"],
  [/\bnpx t3@latest\b/g, "npx fide@latest"],
  [/\b(sudo )?npx t3(?= )/g, "$1npx fide"],
  [
    /https:\/\/t3\.codes\/install\.sh \| T3CODE_VERSION=/g,
    "https://fide.work/install.sh | FIDE_VERSION=",
  ],
  [new RegExp(`${BOUNDARY_BEFORE}t3@`, "g"), "fide@"],
  [new RegExp(`${BOUNDARY_BEFORE}t3 (releases?|version)\\b`, "g"), "fide $1"],
  [/`t3(?=[ `\\])/g, "`fide"],
  [new RegExp(`(?<![\\w./@-])t3(?= (?:${CLI_SUBCOMMANDS})\\b)`, "g"), "fide"],
  [/\b(restart|Stop|Could not install|Could not remove|Could not add|Another) t3\b/g, "$1 fide"],
  [/\bt3 command\b/g, "fide command"],
  [
    /\bFor example, t3 or t3\/ produces t3\/add-search\./g,
    "For example, fide or fide/ produces fide/add-search.",
  ],
  // A command shown on its own, such as `<code>t3</code>`.
  [/^(\s*)t3(\s*)$/g, "$1fide$2"],
];

const rewrite = (text: string): string =>
  UI_TEXT_REWRITES.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    text,
  );

/**
 * Rewrites T3 Code's product names and `t3` CLI commands in text a user reads in Fide. The
 * web, desktop and server builds apply it to upstream's string literals. Agents see different
 * wording (`toFideAgentText`); never apply either to user content or remote errors.
 */
export function toFideUiText(text: string): string {
  let result = "";
  let rest = text;
  for (;;) {
    const kept = KEPT_PHRASES.map((phrase) => [rest.indexOf(phrase), phrase] as const)
      .filter(([index]) => index >= 0)
      .sort(([a], [b]) => a - b)[0];
    if (kept === undefined) return result + rewrite(rest);
    const [index, phrase] = kept;
    result += rewrite(rest.slice(0, index)) + phrase;
    rest = rest.slice(index + phrase.length);
  }
}
