import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Runtime from "effect/Runtime";
import * as Terminal from "effect/Terminal";
import { CliOutput } from "effect/cli";
import { rebrandT3CodeEnvNames } from "@t3tools/shared/fide/env";

// ANSI SGR codes end in `m` (a word char), so match left boundaries after them explicitly.
const L = String.raw`(^|\x1b\[[0-9;]*m|[^\w])`;
// Exclude path and flag separators so lowercase `t3` rules never rewrite paths (`/t3`, `.t3`).
const PL = String.raw`(^|\x1b\[[0-9;]*m|[^\w/.\\-])`;

const BRAND_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // Preserve 15-char table column alignment when replacing padded `T3 Connect     `.
  [new RegExp(`${L}T3 Connect(?= {2,})`, "g"), "$1Fide      "],
  [new RegExp(`${L}T3 Connect\\b`, "g"), "$1Fide"],
  [new RegExp(`${L}T3 Code\\b`, "g"), "$1Fide"],
  [new RegExp(`${L}T3 (relay client|home|server|team|tool)\\b`, "g"), "$1Fide $2"],
  [new RegExp(`${L}your T3 account\\b`, "g"), "$1your Fide account"],
  [new RegExp(`${L}(Start|Restart|do not run) T3\\b`, "g"), "$1$2 Fide"],
  [new RegExp(`${L}T3's\\b`, "g"), "$1Fide's"],
  [
    /https:\/\/t3\.codes\/install\.sh \| T3CODE_VERSION=/g,
    "https://fide.work/install.sh | FIDE_VERSION=",
  ],
  [/https:\/\/t3\.codes\/install\.sh/g, "https://fide.work/install.sh"],
  [/`t3(?=\s|`)/g, "`fide"],
  [/"t3(?=\s|")/g, '"fide'],
  [/\(t3(?=\s)/g, "(fide"],
  [/^([ \t]+(?:\x1b\[[0-9;]*m)?)t3(?=\s)/gm, "$1fide"],
  [/~\/\.local\/bin\/t3\b/g, "~/.local/bin/fide"],
  [/\bwhich -a t3\b/g, "which -a fide"],
  [new RegExp(`${PL}t3@`, "g"), "$1fide@"],
  [
    new RegExp(`${PL}t3(?= (?:command|CLI|version|launcher|releases?|runtimes?)\\b)`, "g"),
    "$1fide",
  ],
  [
    new RegExp(
      `${PL}(Download a newer |Remove |Installed |Another |Could not install |this |This |standalone |older |downloading |so )t3\\b`,
      "g",
    ),
    "$1$2fide",
  ],
  [
    new RegExp(
      `${PL}t3(?= and its background service\\b| is (?:already on|(?:not )?installed|uninstalled)\\b| exits\\b| did not switch\\b| could not confirm\\b)`,
      "g",
    ),
    "$1fide",
  ],
];

// Only rebrand Console output for CLI chrome subcommands, never user content (`thread`, `project`).
const CHROME_SUBCOMMANDS = new Set([
  "",
  "app",
  "auth",
  "browser",
  "connect",
  "doctor",
  "environment",
  "help",
  "install",
  "pair",
  "policy",
  "serve",
  "service",
  "start",
  "status",
  "theme",
  "uninstall",
  "up",
  "update",
]);

export function rebrandCliText(text: string): string {
  let result = text;
  for (const [pattern, replacement] of BRAND_RULES) {
    result = result.replace(pattern, replacement);
  }
  return rebrandT3CodeEnvNames(result);
}

export function shouldRebrandConsoleOutput(args: ReadonlyArray<string>): boolean {
  if (args.includes("--json")) return false;
  const subcommand = args.find((arg) => !arg.startsWith("-")) ?? "";
  return CHROME_SUBCOMMANDS.has(subcommand);
}

function rebrandConsoleArg(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trimStart();
  if (
    trimmed.startsWith("pairingUrl:") ||
    trimmed.startsWith("Pairing URL:") ||
    trimmed.startsWith("App link:")
  ) {
    return value;
  }
  return rebrandCliText(value);
}

const fideCliOutputLayer = Layer.effect(
  CliOutput.Formatter,
  Effect.gen(function* () {
    const base = yield* CliOutput.Formatter;
    return {
      formatHelpDoc: (doc) => rebrandCliText(base.formatHelpDoc(doc)),
      formatCliError: (error) => rebrandCliText(base.formatCliError(error)),
      formatError: (error) => rebrandCliText(base.formatError(error)),
      formatErrors: (errors) => rebrandCliText(base.formatErrors(errors)),
      formatVersion: (name, version) => rebrandCliText(base.formatVersion(name, version)),
    } satisfies CliOutput.Formatter;
  }),
);

function fideConsoleLayer(args: ReadonlyArray<string>) {
  if (!shouldRebrandConsoleOutput(args)) return Layer.empty;
  return Layer.effect(
    Console.Console,
    Effect.gen(function* () {
      const base = yield* Console.Console;
      const wrap =
        (fn: (...values: ReadonlyArray<unknown>) => void) =>
        (...values: ReadonlyArray<unknown>) =>
          fn(...values.map(rebrandConsoleArg));
      return Object.assign(Object.create(base), {
        log: wrap(base.log.bind(base)),
        error: wrap(base.error.bind(base)),
        warn: wrap(base.warn.bind(base)),
        info: wrap(base.info.bind(base)),
      }) as Console.Console;
    }),
  );
}

function fideTerminalLayer(args: ReadonlyArray<string>) {
  if (!shouldRebrandConsoleOutput(args)) return Layer.empty;
  return Layer.effect(
    Terminal.Terminal,
    Effect.gen(function* () {
      const base = yield* Terminal.Terminal;
      return Terminal.Terminal.of({
        ...base,
        // Untraced: prompt rendering writes every redraw frame through display.
        display: Effect.fnUntraced(function* (text: string) {
          return yield* base.display(rebrandCliText(text));
        }),
      });
    }),
  );
}

/** Logs uncaught CLI failures inside the branding layer so `NodeRuntime.runMain` does not log them unbranded. */
export const reportFideCliFailure = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.tapCause(effect, (cause) => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.void;
    return Runtime.getErrorReported(Cause.squash(cause)) ? Effect.logError(cause) : Effect.void;
  });

/** Rebrands upstream CLI help, errors, prompts, and status output to Fide without editing upstream CLI files. */
export function fideCliBrandingLayer(args: ReadonlyArray<string>) {
  return Layer.mergeAll(fideCliOutputLayer, fideConsoleLayer(args), fideTerminalLayer(args));
}
